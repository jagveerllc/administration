using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Administration.Infrastructure.Migrations
{
    /// <summary>
    /// A case is open, appealed or closed. Whether it is urgent and who works on it have columns of their own. A decision about an item
    /// sends no notice of its own any more.
    /// </summary>
    public partial class OneOpenStatus : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
            UPDATE "Cases" SET "Status"='open' WHERE "Status" IN ('new','review','escalated');
            DELETE FROM "Notices" WHERE "Topic"='visibility' AND "DeliveredAt" IS NULL;
            """);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder) =>
            migrationBuilder.Sql("""UPDATE "Cases" SET "Status"='new' WHERE "Status"='open'""");
    }
}
