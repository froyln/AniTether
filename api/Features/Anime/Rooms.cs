using System.Security.Claims;
using Microsoft.Extensions.Caching.Memory;

namespace AniTether.Api.Features.Anime;

public static class Rooms
{
    public record State(int Anime, int Episode, double Seconds, bool Playing);
    private record Room(string Host, State State);

    public static void MapRooms(this WebApplication app)
    {
        var rooms = app.MapGroup("/api/rooms").RequireAuthorization().RequireRateLimiting("rooms");
        rooms.MapPost("/", (State state, ClaimsPrincipal user, IMemoryCache cache) =>
        {
            if (!Valid(state)) return Results.BadRequest();
            var id = Guid.NewGuid();
            cache.Set(("room", id), new Room(user.FindFirstValue(ClaimTypes.NameIdentifier)!, state), TimeSpan.FromMinutes(2));
            return Results.Ok(new { id });
        });
        rooms.MapGet("/{id:guid}", (Guid id, IMemoryCache cache, HttpResponse response) =>
        {
            response.Headers.CacheControl = "no-store";
            return cache.Get<Room>(("room", id)) is { } room ? Results.Ok(room.State) : Results.NotFound();
        });
        rooms.MapPut("/{id:guid}", (Guid id, State state, ClaimsPrincipal user, IMemoryCache cache) =>
        {
            if (cache.Get<Room>(("room", id)) is not { } room) return Results.NotFound();
            if (room.Host != user.FindFirstValue(ClaimTypes.NameIdentifier)) return Results.Forbid();
            if (!Valid(state) || state.Anime != room.State.Anime || state.Episode != room.State.Episode)
                return Results.BadRequest();
            cache.Set(("room", id), room with { State = state }, TimeSpan.FromMinutes(2));
            return Results.NoContent();
        });
    }

    private static bool Valid(State state) => state.Anime > 0 && state.Episode is > 0 and <= 10000
        && state.Seconds is >= 0 and <= 86400;
}
