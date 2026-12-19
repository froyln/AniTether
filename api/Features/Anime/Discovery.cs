using System.Security.Claims;
using System.Text.Json;
using AniTether.Api.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace AniTether.Api.Features.Anime;

public record Release(int MediaId, int Episode, long AiringAt);
public record Related(int Id, string Title, string Kind, string? Format);

public partial class AniListClient
{
    public async Task<List<Release>> ScheduleAsync(int[] ids, CancellationToken ct)
    {
        const string query = """
            query ($ids:[Int], $start:Int, $end:Int, $page:Int) {
              Page(page:$page, perPage:50) {
                pageInfo { hasNextPage }
                airingSchedules(mediaId_in:$ids, airingAt_greater:$start, airingAt_lesser:$end, sort:TIME) {
                  mediaId episode airingAt
                }
              }
            }
            """;
        var result = new List<Release>();
        var start = DateTimeOffset.UtcNow.AddDays(-1).ToUnixTimeSeconds();
        foreach (var chunk in ids.Chunk(50))
        {
            var key = "schedule:" + string.Join(',', chunk);
            if (!cache.TryGetValue(key, out List<Release>? releases) || releases == null)
            {
                releases = [];
                for (var page = 1; page <= 10; page++)
                {
                    var data = await PostAsync(query, new { ids = chunk, start, end = start + 9 * 86400, page }, ct)
                        ?? throw new HttpRequestException();
                    var batch = data.GetProperty("Page");
                    releases.AddRange(batch.GetProperty("airingSchedules").Deserialize<Release[]>(JsonOpts) ?? []);
                    if (!batch.GetProperty("pageInfo").GetProperty("hasNextPage").GetBoolean()) break;
                }
                cache.Set(key, releases, TimeSpan.FromMinutes(30));
            }
            result.AddRange(releases);
        }
        return result.OrderBy(r => r.AiringAt).ToList();
    }

    public async Task<List<Related>> RelationsAsync(int id, CancellationToken ct)
    {
        if (cache.TryGetValue(("relations", id), out List<Related>? hit) && hit != null) return hit;
        const string query = """
            query ($id:Int) { Media(id:$id,type:ANIME) {
              relations { edges { relationType node { id type isAdult format title { romaji english } } } }
            } }
            """;
        var result = new List<Related>();
        if (await PostAsync(query, new { id }, ct) is not { } data) return result;
        foreach (var edge in data.GetProperty("Media").GetProperty("relations").GetProperty("edges").EnumerateArray())
        {
            var node = edge.GetProperty("node");
            if (node.ValueKind != JsonValueKind.Object || node.GetProperty("type").GetString() != "ANIME"
                || node.GetProperty("isAdult").ValueKind != JsonValueKind.False) continue;
            var title = node.GetProperty("title").Deserialize<AniListTitle>(JsonOpts)!;
            result.Add(new(node.GetProperty("id").GetInt32(), title.English ?? title.Romaji,
                edge.GetProperty("relationType").GetString() ?? "OTHER", node.GetProperty("format").GetString()));
        }
        return cache.Set(("relations", id), result.OrderByDescending(r => r.Kind == "SEQUEL").ToList(), TimeSpan.FromDays(1));
    }
}

public static class Discovery
{
    public static void MapDiscovery(this WebApplication app)
    {
        app.MapGet("/api/calendar", async (ClaimsPrincipal principal, UserManager<ApplicationUser> users,
            AppDbContext db, AniListClient client, CancellationToken ct) =>
        {
            var user = users.GetUserId(principal)!;
            var ids = await db.ListEntries.Where(e => e.UserId == user &&
                (e.Status == ListStatus.Watching || e.Status == ListStatus.Rewatching || e.Status == ListStatus.PlanToWatch)
                && e.Anime!.AiringStatus != "FINISHED").OrderBy(e => e.AnilistId).Select(e => e.AnilistId).ToArrayAsync(ct);
            return await client.ScheduleAsync(ids, ct);
        }).RequireAuthorization().RequireRateLimiting("aniList");

        app.MapGet("/api/anime/{id:int}/relations", (int id, AniListClient client, CancellationToken ct) =>
            client.RelationsAsync(id, ct)).RequireAuthorization().RequireRateLimiting("aniList");

        app.MapGet("/api/history", async (ClaimsPrincipal principal, UserManager<ApplicationUser> users,
            AppDbContext db, CancellationToken ct) =>
        {
            var user = users.GetUserId(principal)!;
            var changes = await db.SyncChanges.Where(c => c.UserId == user && c.EntityType == "listEntry")
                .OrderByDescending(c => c.Cursor).Take(1000).Select(c => new { c.EntityKey, c.SnapshotJson, c.CreatedAt }).ToListAsync(ct);
            var last = new Dictionary<string, int>();
            var events = new List<object>();
            foreach (var change in changes.AsEnumerable().Reverse())
            {
                if (change.SnapshotJson == null) { last.Remove(change.EntityKey); continue; }
                using var doc = JsonDocument.Parse(change.SnapshotJson);
                var progress = doc.RootElement.GetProperty("progress").GetInt32();
                if (progress > last.GetValueOrDefault(change.EntityKey))
                    events.Add(new { id = int.Parse(change.EntityKey), progress, change.CreatedAt });
                last[change.EntityKey] = progress;
            }
            return events.AsEnumerable().Reverse().Take(50);
        }).RequireAuthorization();

        app.MapGet("/api/admin/overview", async (AppDbContext db, CancellationToken ct) =>
        {
            var since = DateTimeOffset.UtcNow.AddDays(-7);
            return new
            {
                databaseBytes = await db.Database.SqlQuery<long>($"SELECT pg_database_size(current_database()) AS \"Value\"").SingleAsync(ct),
                users = await db.Users.CountAsync(ct),
                active = await db.SyncChanges.Where(c => c.CreatedAt >= since).Select(c => c.UserId).Distinct().CountAsync(ct),
                sources = await db.Sources.CountAsync(ct),
            };
        }).RequireAuthorization(p => p.RequireRole(Roles.Admin));
    }
}
