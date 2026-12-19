using AniTether.Api.Data;
using AniTether.Api.Features.Anime;
using Microsoft.Extensions.Caching.Memory;

namespace AniTether.Api.Tests;

public class DiscoveryTests
{
    private static RecommendationSeed Seed(int id, int score = 9) => new(id, score, ListStatus.Completed, DateTimeOffset.UnixEpoch);

    [Fact]
    public async Task FavoritesShareCacheButExclusionsRemainPrivate()
    {
        int calls = 0;
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var client = new AniListClient(new HttpClient(new FakeHandler(_ =>
        {
            calls++;
            return FakeHandler.Json("""
              {"data":{"Page":{"media":[
              {"id":1,"recommendations":{"nodes":[
              {"rating":6,"mediaRecommendation":{"id":3,"type":"ANIME","isAdult":false,"title":{"romaji":"A"}}},
              {"rating":10,"mediaRecommendation":{"id":4,"type":"ANIME","isAdult":false,"title":{"romaji":"B"}}},
              {"rating":50,"mediaRecommendation":{"id":5,"type":"ANIME","isAdult":true}},
              {"rating":50,"mediaRecommendation":null}]}},
              {"id":2,"recommendations":{"nodes":[
              {"rating":6,"mediaRecommendation":{"id":3,"type":"ANIME","isAdult":false,"title":{"romaji":"A"}}}]}}
              ]}}}
              """);
        })), cache);

        Assert.Empty(await client.RecommendAsync([Seed(1, 5)], default));
        Assert.Equal(0, calls);
        Assert.Equal([3, 4], (await client.RecommendAsync([Seed(1), Seed(2)], default)).Select(m => m.Id));
        Assert.Equal([4], (await client.RecommendAsync([Seed(1), Seed(3, 2)], default)).Select(m => m.Id));
        Assert.Equal(1, calls);
    }

    [Fact]
    public async Task ScheduleCachesAndSorts()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var calls = 0;
        var client = new AniListClient(new HttpClient(new FakeHandler(_ =>
        {
            calls++;
            return FakeHandler.Json("""
                {"data":{"Page":{"pageInfo":{"hasNextPage":false},"airingSchedules":[
                {"mediaId":1,"episode":2,"airingAt":200},{"mediaId":1,"episode":1,"airingAt":100}]}}}
                """);
        })), cache);
        Assert.Equal([1,2], (await client.ScheduleAsync([1], default)).Select(r => r.Episode));
        await client.ScheduleAsync([1], default);
        Assert.Equal(1, calls);
    }
}
