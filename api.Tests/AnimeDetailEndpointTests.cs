using System.Net;
using System.Net.Http.Json;
using AniTether.Api.Data;
using AniTether.Api.Features.Anime;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace AniTether.Api.Tests;

/// <summary>AniList answers 429 to everything here: the anime page must still work from the cache.</summary>
[Collection(PostgresCollection.Name)]
public class AnimeDetailEndpointTests : IAsyncLifetime
{
    private readonly PostgresFixture _postgres;
    private string _connectionString = null!;

    public AnimeDetailEndpointTests(PostgresFixture postgres) => _postgres = postgres;

    private WebApplicationFactory<Program>? _factory;

    public async Task InitializeAsync()
    {
        _connectionString = await _postgres.CreateDatabaseAsync();

        _factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("ConnectionStrings:Default", _connectionString);
            builder.ConfigureTestServices(services => services.AddHttpClient("external")
                .ConfigurePrimaryHttpMessageHandler(() => new FakeHandler(request =>
                {
                    if (request.Headers.Authorization?.Parameter == "empty") return FakeHandler.Json("{}");
                    Assert.Equal("Bearer testtoken", request.Headers.Authorization?.ToString());
                    if (request.Method == HttpMethod.Put)
                        return FakeHandler.Json("""{"status":"plan_to_watch","score":0,"num_episodes_watched":0}""");
                    if (request.Content?.ReadAsStringAsync().GetAwaiter().GetResult().Contains("SaveMediaListEntry") == true)
                        return FakeHandler.Json("""{"data":{"SaveMediaListEntry":{"id":123}}}""");
                    return request.RequestUri!.Host == "api.myanimelist.net"
                        ? FakeHandler.Json("""{"my_list_status":{"status":"watching","score":7,"num_episodes_watched":3}}""")
                        : FakeHandler.Json("""{"data":{"Media":{"mediaListEntry":{"status":"CURRENT","score":7,"progress":3}}}}""");
                })));
            builder.ConfigureTestServices(services =>
                services.AddHttpClient<AniListClient>()
                    .ConfigurePrimaryHttpMessageHandler(() => new FakeHandler(_ => new HttpResponseMessage(HttpStatusCode.TooManyRequests))));
        });

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Database.MigrateAsync();
        // Still airing, so every view tries to re-sync from AniList first.
        db.Anime.Add(new Anime { AnilistId = 1, TitleRomaji = "Airing Show", MalId = 9, AiringStatus = "RELEASING", SyncedAt = DateTimeOffset.UtcNow });
        await db.SaveChangesAsync();
    }

    public async Task DisposeAsync()
    {
        if (_factory is not null)
        {
            await _factory.DisposeAsync();
        }
    }

    [Fact]
    public async Task AniListRateLimited_ServesTheCachedAnime()
    {
        var client = await TestUsers.CreateAndLoginAsync(_factory!, "detail@test.local");

        var detail = await client.GetFromJsonAsync<AnimeDetailResponse>("/api/anime/1");

        Assert.Equal("Airing Show", detail!.Anime.TitleRomaji);
    }

    [Fact]
    public async Task RoomsRejectGuestWritesAndAnonymousReads()
    {
        var host = await TestUsers.CreateAndLoginAsync(_factory!, "host@test.local");
        var guest = await TestUsers.CreateAndLoginAsync(_factory!, "guest@test.local");
        var state = new Rooms.State(1, 2, 3, true);
        var response = await host.PostAsJsonAsync("/api/rooms", state);
        var id = (await response.Content.ReadFromJsonAsync<Dictionary<string, Guid>>())!["id"];
        var path = "/api/rooms/" + id;
        Assert.Equal(HttpStatusCode.Unauthorized, (await _factory!.CreateClient().GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.PutAsJsonAsync(path, state)).StatusCode);
        Assert.Equal(state, await guest.GetFromJsonAsync<Rooms.State>(path));
        Assert.Equal(HttpStatusCode.NoContent, (await host.PutAsJsonAsync(path, state)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.GetAsync("/api/admin/overview")).StatusCode);
    }

    [Theory]
    [InlineData("mal")]
    [InlineData("anilist")]
    public async Task ExternalReadIsScopedToLocalEntry(string provider)
    {
        var client = await TestUsers.CreateAndLoginAsync(_factory!, "sync@test.local");
        var path = $"/api/external/{provider}/1";
        var input = new { token = "testtoken", push = false };
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsJsonAsync(path, input)).StatusCode);
        (await client.PostAsJsonAsync("/api/list", new { anilistId = 1 })).EnsureSuccessStatusCode();
        var result = await client.PostAsJsonAsync(path, input);
        Assert.Equal(3, (await result.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("progress").GetInt32());
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsJsonAsync(path, new { token = "testtoken", push = true })).StatusCode);
        Assert.Equal(HttpStatusCode.BadGateway, (await client.PostAsJsonAsync(path, new { token = "empty", push = true })).StatusCode);
    }

    [Fact]
    public async Task OverviewAndHistoryRespectAccountBoundaries()
    {
        var admin = await TestUsers.CreateAndLoginAsync(_factory!, "owner@test.local", Roles.Admin);
        var guest = await TestUsers.CreateAndLoginAsync(_factory!, "viewer@test.local");
        (await admin.PostAsJsonAsync("/api/list", new { anilistId = 1 })).EnsureSuccessStatusCode();
        (await admin.PatchAsJsonAsync("/api/list/1", new { progress = 2 })).EnsureSuccessStatusCode();
        var metrics = await admin.GetFromJsonAsync<System.Text.Json.JsonElement>("/api/admin/overview");
        Assert.Equal(2, metrics.GetProperty("users").GetInt32());
        Assert.Equal(1, metrics.GetProperty("active").GetInt32());
        Assert.True(metrics.GetProperty("databaseBytes").GetInt64() > 0);
        Assert.Single((await admin.GetFromJsonAsync<object[]>("/api/history"))!);
        Assert.Empty((await guest.GetFromJsonAsync<object[]>("/api/history"))!);
        Assert.Empty((await guest.GetFromJsonAsync<object[]>("/api/calendar"))!);
        Assert.Empty((await guest.GetFromJsonAsync<object[]>("/api/catalog/recommendations"))!);
    }
}
