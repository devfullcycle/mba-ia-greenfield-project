import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideosTable1795916413313 implements MigrationInterface {
  name = 'CreateVideosTable1795916413313';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."videos_status_enum" AS ENUM('uploading', 'uploaded', 'processing', 'ready', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "public_id" character varying(16) NOT NULL, "owner_id" uuid NOT NULL, "status" "public"."videos_status_enum" NOT NULL, "storage_key" character varying NOT NULL, "upload_id" character varying, "declared_size_bytes" bigint NOT NULL, "duration_seconds" numeric, "metadata" jsonb, "thumbnail_key" character varying, "failure_reason" character varying, "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_39a1f0fe7991162aace659078ec" UNIQUE ("public_id"), CONSTRAINT "PK_e4c86c0cf95aff16e9fb8220f6b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_status_created_at" ON "videos" ("status", "created_at") `,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_b89ed5035c8cb525f39f7f8b6b9" FOREIGN KEY ("owner_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_b89ed5035c8cb525f39f7f8b6b9"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_videos_status_created_at"`,
    );
    await queryRunner.query(`DROP TABLE "videos"`);
    await queryRunner.query(`DROP TYPE "public"."videos_status_enum"`);
  }
}
