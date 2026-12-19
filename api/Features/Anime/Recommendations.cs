using System.Text.Json;
using AniTether.Api.Data;
using Microsoft.Extensions.Caching.Memory;

namespace AniTether.Api.Features.Anime;

public record RecommendationSeed(int Id, int? Score, ListStatus Status, DateTimeOffset UpdatedAt);

public partial class AniListClient
{
    private record Suggestion(int Rating, AniListMedia Media);

    private const string SuggestionsQuery = $$"""
        query ($ids: [Int]) {
          Page(perPage: 5) {
            media(type: ANIME, id_in: $ids) {
              id
              recommendations(perPage: 15, sort: RATING_DESC) {
                nodes {
                  rating
                  mediaRecommendation {
                    type
                    isAdult
                    {{MediaFields}}
                  }
                }
              }
            }
          }
        }
        """;

    public async Task<AniListMedia[]> RecommendAsync(IReadOnlyList<RecommendationSeed> list, CancellationToken ct)
    {
        var seeds = list.Where(e => e.Score >= 7 && e.Status is ListStatus.Completed or ListStatus.Watching or ListStatus.Rewatching)
            .OrderByDescending(e => e.Score).ThenByDescending(e => e.UpdatedAt).ThenBy(e => e.Id)
            .Take(5).ToDictionary(e => e.Id);
        var known = list.Select(e => e.Id).ToHashSet();
        var suggestions = new Dictionary<int, Suggestion[]>();
        var missing = new List<int>();
        foreach (var id in seeds.Keys)
        {
            if (cache.TryGetValue(("suggestions", id), out Suggestion[]? hit) && hit != null)
                suggestions[id] = hit;
            else
                missing.Add(id);
        }

        if (missing.Count > 0)
        {
            var data = await PostAsync(SuggestionsQuery, new { ids = missing }, ct)
                ?? throw new HttpRequestException("AniList returned no recommendations data.");
            foreach (var item in data.GetProperty("Page").GetProperty("media").EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object) continue;
                var id = item.GetProperty("id").GetInt32();
                if (!missing.Contains(id) || !item.TryGetProperty("recommendations", out var page)
                    || page.ValueKind != JsonValueKind.Object || !page.TryGetProperty("nodes", out var nodes)
                    || nodes.ValueKind != JsonValueKind.Array) continue;

                var picks = new List<Suggestion>();
                foreach (var node in nodes.EnumerateArray())
                {
                    if (node.ValueKind != JsonValueKind.Object || !node.TryGetProperty("mediaRecommendation", out var media)
                        || media.ValueKind != JsonValueKind.Object || media.GetProperty("type").GetString() != "ANIME"
                        || media.GetProperty("isAdult").ValueKind != JsonValueKind.False
                        || !node.TryGetProperty("rating", out var rating) || rating.ValueKind != JsonValueKind.Number
                        || rating.GetInt32() <= 0) continue;
                    if (media.Deserialize<AniListMedia>(JsonOpts) is { Title.Romaji: not null } anime)
                        picks.Add(new(rating.GetInt32(), anime));
                }
                suggestions[id] = cache.Set(("suggestions", id), picks.DistinctBy(p => p.Media.Id).ToArray(), TimeSpan.FromHours(24));
            }
        }

        // Only public AniList results are shared. Recompute weights and exclusions for each account.
        return suggestions.SelectMany(pair => pair.Value.Select(p => new
            {
                p.Media,
                Weight = seeds[pair.Key].Score!.Value * Math.Log(1.0 + p.Rating)
            }))
            .Where(p => !known.Contains(p.Media.Id))
            .GroupBy(p => p.Media.Id)
            .OrderByDescending(group => group.Sum(p => p.Weight)).ThenBy(group => group.Key)
            .Take(20).Select(group => group.First().Media).ToArray();
    }
}
