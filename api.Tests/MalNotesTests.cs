using System.Text;
using AniTether.Api.Data;
using AniTether.Api.Features.Anime;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace AniTether.Api.Tests;

[Collection(PostgresCollection.Name)]
public class MalNotesTests(PostgresFixture postgres)
{
    [Fact]
    public async Task ImportRestoresExportedCommentsWithoutOverwritingLocalNotes()
    {
        var connection = await postgres.CreateDatabaseAsync();
        await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("ConnectionStrings:Default", connection);
            builder.ConfigureTestServices(services => services.AddHttpClient<AniListClient>()
                .ConfigurePrimaryHttpMessageHandler(() => new FakeHandler(_ => FakeHandler.Json("""
                    {"data":{"Page":{"media":[{"id":1,"idMal":2,"title":{"romaji":"Test"}}]}}}
                    """))));
        });
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        await db.Database.MigrateAsync();
        var client = await TestUsers.CreateAndLoginAsync(factory, "notes@test.local");

        async Task Import(string notes)
        {
            using var form = new MultipartFormDataContent();
            form.Add(new StringContent($"""
                <myanimelist><anime><series_animedb_id>2</series_animedb_id>
                <my_comments>{notes}</my_comments></anime></myanimelist>
                """, Encoding.UTF8, "application/xml"), "file", "list.xml");
            (await client.PostAsync("/api/import/mal", form)).EnsureSuccessStatusCode();
        }

        await Import("One &amp; two");
        Assert.Equal("One & two", (await db.ListEntries.AsNoTracking().SingleAsync()).Notes);
        await Import("Different");
        Assert.Equal("One & two", (await db.ListEntries.AsNoTracking().SingleAsync()).Notes);
    }
}
