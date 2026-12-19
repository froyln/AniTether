using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Json;
using AniTether.Api.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace AniTether.Api.Features.Import;

public static class ExternalSync
{
    public record Transfer(string Token, bool Push);
    public record Remote(ListStatus Status, int Progress, int Score);

    private static readonly Dictionary<ListStatus, (string AniList, string Mal)> Statuses = new()
    {
        [ListStatus.Watching] = ("CURRENT", "watching"),
        [ListStatus.PlanToWatch] = ("PLANNING", "plan_to_watch"),
        [ListStatus.Completed] = ("COMPLETED", "completed"),
        [ListStatus.Dropped] = ("DROPPED", "dropped"),
        [ListStatus.OnHold] = ("PAUSED", "on_hold"),
        [ListStatus.Rewatching] = ("REPEATING", "watching")
    };

    public static void MapExternalSync(this WebApplication app)
    {
        app.MapPost("/api/external/{provider}/{id:int}", async (string provider, int id, Transfer input,
            ClaimsPrincipal principal, UserManager<ApplicationUser> users, AppDbContext db,
            IHttpClientFactory factory, CancellationToken ct) =>
        {
            if (provider is not ("anilist" or "mal") || string.IsNullOrWhiteSpace(input.Token)
                || input.Token.Length > 8192 || input.Token.Any(char.IsControl)) return Results.BadRequest();
            var userId = users.GetUserId(principal)!;
            var entry = await db.ListEntries.AsNoTracking().Include(e => e.Anime)
                .SingleOrDefaultAsync(e => e.UserId == userId && e.AnilistId == id, ct);
            if (entry == null || (provider == "mal" && entry.Anime!.MalId == null)) return Results.NotFound();
            using var client = factory.CreateClient("external");
            using var request = provider == "mal" ? MalRequest(entry, input.Push) : AniListRequest(entry, input.Push);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", input.Token.Trim());
            try
            {
                using var response = await client.SendAsync(request, ct);
                response.EnsureSuccessStatusCode();
                using var doc = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
                var root = doc.RootElement;
                if (root.TryGetProperty("errors", out _)) return Results.BadRequest(new { error = "Provider rejected the request." });
                if (input.Push)
                {
                    var confirmed = provider == "mal"
                        ? root.TryGetProperty("status", out var savedStatus) && savedStatus.GetString() == Statuses[entry.Status].Mal
                            && root.TryGetProperty("num_episodes_watched", out var count) && count.TryGetInt32(out var watched)
                            && watched == entry.Progress
                            && root.TryGetProperty("score", out var score) && score.TryGetInt32(out var rating)
                            && rating == (entry.Score ?? 0)
                            && (root.TryGetProperty("is_rewatching", out var repeat) && repeat.GetBoolean()) == (entry.Status == ListStatus.Rewatching)
                        : root.TryGetProperty("data", out var data) && data.TryGetProperty("SaveMediaListEntry", out var saved)
                            && saved.TryGetProperty("id", out var savedId) && savedId.TryGetInt32(out var entryId) && entryId > 0;
                    if (!confirmed)
                        return Results.Json(new { error = "The service did not confirm the update. Check the remote entry." }, statusCode: 502);
                    return Results.NoContent();
                }
                var item = provider == "mal"
                    ? root.TryGetProperty("my_list_status", out var status) ? status : default
                    : root.GetProperty("data").GetProperty("Media").GetProperty("mediaListEntry");
                if (item.ValueKind != JsonValueKind.Object) return Results.NotFound(new { error = "No remote entry." });
                var value = item.GetProperty("status").GetString();
                var mapped = provider == "mal" && item.TryGetProperty("is_rewatching", out var rewatch) && rewatch.GetBoolean()
                    ? ListStatus.Rewatching : Statuses.First(s => (provider == "mal" ? s.Value.Mal : s.Value.AniList) == value).Key;
                return Results.Ok(new Remote(mapped, item.GetProperty(provider == "mal" ? "num_episodes_watched" : "progress").GetInt32(),
                    item.GetProperty("score").GetInt32()));
            }
            catch (Exception e) when (!ct.IsCancellationRequested && e is HttpRequestException or JsonException or InvalidOperationException or KeyNotFoundException or TaskCanceledException)
            {
                return Results.Json(new { error = "Sync failed. Check the token and provider availability." }, statusCode: 502);
            }
        }).RequireAuthorization().RequireRateLimiting("aniList");
    }

    private static HttpRequestMessage AniListRequest(ListEntry entry, bool push)
    {
        const string query = "query ($id:Int) { Media(id:$id,type:ANIME) { mediaListEntry { status progress score(format:POINT_10) } } }";
        const string mutation = "mutation ($id:Int,$status:MediaListStatus,$progress:Int,$score:Int) { SaveMediaListEntry(mediaId:$id,status:$status,progress:$progress,scoreRaw:$score) { id } }";
        return new(HttpMethod.Post, "https://graphql.anilist.co")
        {
            Content = JsonContent.Create(new
            {
                query = push ? mutation : query,
                variables = new { id = entry.AnilistId, status = Statuses[entry.Status].AniList,
                    progress = entry.Progress, score = (entry.Score ?? 0) * 10 }
            })
        };
    }

    private static HttpRequestMessage MalRequest(ListEntry entry, bool push)
    {
        var url = $"https://api.myanimelist.net/v2/anime/{entry.Anime!.MalId}";
        if (!push) return new(HttpMethod.Get, url + "?fields=my_list_status");
        return new(HttpMethod.Put, url + "/my_list_status")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string,string>
            {
                ["status"] = Statuses[entry.Status].Mal,
                ["is_rewatching"] = entry.Status == ListStatus.Rewatching ? "true" : "false",
                ["score"] = (entry.Score ?? 0).ToString(),
                ["num_watched_episodes"] = entry.Progress.ToString()
            })
        };
    }
}
