using AniTether.Api.Data;
using AniTether.Api.Features.Anime;
using AniTether.Api.Features.Sync;
using Microsoft.EntityFrameworkCore;

namespace AniTether.Api.Features.Import;

/// <summary>One normalized row to merge, regardless of where it came from (AniList list vs MAL export).</summary>
public record ImportItem(AniListMedia Media, ListStatus Status, int Progress, int? Score,
    DateTimeOffset? StartedAt, DateTimeOffset? FinishedAt, string? Notes = null);

public static class ImportRunner
{
    public static async Task<ImportSummary> ApplyAsync(AppDbContext db, string userId, IReadOnlyList<ImportItem> items, CancellationToken ct)
    {
        int added = 0, updated = 0, skipped = 0;
        var changedEntries = new List<ListEntry>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await SyncChangeWriter.LockAccountAsync(db, userId, ct);

        var ids = items.Select(i => i.Media.Id).Distinct().ToArray();
        var titles = await db.Anime.Where(a => ids.Contains(a.AnilistId)).ToDictionaryAsync(a => a.AnilistId, ct);
        var entries = await db.ListEntries.Where(e => e.UserId == userId && ids.Contains(e.AnilistId))
            .ToDictionaryAsync(e => e.AnilistId, ct);

        foreach (var item in items.GroupBy(i => i.Media.Id).Select(group => group.MaxBy(i => i.Progress)!))
        {
            if (!titles.TryGetValue(item.Media.Id, out var anime))
            {
                anime = new Data.Anime { AnilistId = item.Media.Id, TitleRomaji = item.Media.Title.Romaji };
                db.Anime.Add(anime);
            }
            AnimeEndpoints.CopyMedia(anime, item.Media);

            var entry = entries.GetValueOrDefault(anime.AnilistId);
            var isNew = entry is null;
            if (entry is null)
            {
                entry = new ListEntry { Id = Guid.NewGuid(), UserId = userId, AnilistId = anime.AnilistId, Anime = anime };
                db.ListEntries.Add(entry);
            }

            var willApply = isNew || item.Progress >= entry.Progress;
            entry.MergeImport(isNew, item.Status, item.Progress, item.Score, item.StartedAt, item.FinishedAt, anime.Episodes);

            if (willApply && string.IsNullOrEmpty(entry.Notes) && item.Notes != null)
                entry.Notes = item.Notes;

            if (isNew) added++;
            else if (willApply) updated++;
            else skipped++;

            if (willApply) changedEntries.Add(entry);
        }

        foreach (var entry in changedEntries)
        {
            await SyncChangeWriter.RecordListEntryAsync(db, entry, manualProgress: false, ct);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return new ImportSummary(added, updated, skipped, Unmatched: 0);
    }

    public static ListStatus MapAniListStatus(string status) => status switch
    {
        "CURRENT" => ListStatus.Watching,
        "PLANNING" => ListStatus.PlanToWatch,
        "COMPLETED" => ListStatus.Completed,
        "DROPPED" => ListStatus.Dropped,
        "PAUSED" => ListStatus.OnHold,
        "REPEATING" => ListStatus.Rewatching,
        _ => ListStatus.PlanToWatch,
    };
}
