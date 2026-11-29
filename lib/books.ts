import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database, DatabaseSession } from "./database";
import { LedgerError } from "./ledger-error";

const name = z.string().trim().min(1, "请输入账本名称").max(40, "账本名称最多 40 字");
const target = { id: z.uuid(), version: z.number().int().positive() };

export const bookCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), operationId: z.uuid(), name }),
  z.object({ action: z.literal("rename"), ...target, name }),
  z.object({ action: z.literal("delete"), ...target }),
  z.object({ action: z.literal("restore"), ...target }),
]);
export type BookCommand = z.infer<typeof bookCommandSchema>;
export type LedgerScope = { owner: string; book: string };
export type Book = { id: string; name: string; version: number; deleted: boolean };
export type BookList = { books: Book[]; trash: Book[] };

const bookColumns = "id, name, version, deleted_at IS NOT NULL AS deleted";

async function useBookOwner(session: DatabaseSession, owner: string) {
  await session.query("SELECT set_config('finance.book_owner_id', $1, true)", [owner]);
}

async function ensureDefaultBook(session: DatabaseSession, owner: string) {
  await session.query(
    `INSERT INTO finance.books (id, owner_id, name)
     SELECT $1::uuid, $1::uuid, '默认账本'
     WHERE NOT EXISTS (SELECT 1 FROM finance.books WHERE id = $1)
     ON CONFLICT (id) DO NOTHING`, [owner],
  );
}

export async function requireActiveBook(session: DatabaseSession, scope: LedgerScope) {
  await useBookOwner(session, scope.owner);
  const [book] = await session.query(
    "SELECT id FROM finance.books WHERE owner_id = $1 AND id = $2 AND deleted_at IS NULL", [scope.owner, scope.book],
  );
  if (!book) throw new LedgerError("账本不存在或已移到回收站", 404);
}

export function listBooks(database: Database, owner: string): Promise<BookList> {
  return database.transaction(async (session) => {
    await useBookOwner(session, owner);
    await ensureDefaultBook(session, owner);
    const books = await session.query<Book>(
      `SELECT ${bookColumns} FROM finance.books WHERE owner_id = $1 ORDER BY created_at, id`, [owner],
    );
    return { books: books.filter(({ deleted }) => !deleted), trash: books.filter(({ deleted }) => deleted) };
  });
}

export async function scopeFromRequest(database: Database, owner: string, request: Request): Promise<LedgerScope> {
  const raw = new URL(request.url).searchParams.get("book");
  if (raw === null) {
    await listBooks(database, owner);
    return { owner, book: owner.toLowerCase() };
  }
  const book = z.uuid().safeParse(raw);
  if (!book.success) throw new LedgerError("账本编号无效");
  return { owner, book: book.data.toLowerCase() };
}

export async function lockLedger(session: DatabaseSession, book: string) {
  await session.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))", [book]);
}

export async function changeBook(database: Database, owner: string, command: BookCommand): Promise<Book> {
  try {
    return await database.transaction(async (session) => {
      await useBookOwner(session, owner);
      await session.query("SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 1))", [owner]);
      await ensureDefaultBook(session, owner);
      if (command.action === "create") {
        const [prior] = await session.query<Book>(
          `SELECT ${bookColumns} FROM finance.books WHERE owner_id = $1 AND creation_request = $2`, [owner, command.operationId],
        );
        if (prior) return prior;
        const [created] = await session.query<Book>(
          `INSERT INTO finance.books (id, owner_id, name, creation_request)
           VALUES ($1, $2, $3, $4) RETURNING ${bookColumns}`, [randomUUID(), owner, command.name, command.operationId],
        );
        return created;
      }

      const [book] = await session.query<Book>(
        `SELECT ${bookColumns} FROM finance.books WHERE owner_id = $1 AND id = $2`, [owner, command.id],
      );
      if (!book) throw new LedgerError("账本不存在", 404);
      if (book.version !== command.version) throw new LedgerError("账本已在其他设备上更改，请刷新后重试", 409);
      if (book.deleted !== (command.action === "restore")) throw new LedgerError("账本状态已更改，请刷新后重试", 409);

      if (command.action === "rename") {
        const [renamed] = await session.query<Book>(
          `UPDATE finance.books SET name = $3, version = version + 1
           WHERE owner_id = $1 AND id = $2 RETURNING ${bookColumns}`, [owner, book.id, command.name],
        );
        return renamed;
      }

      if (command.action === "delete") {
        const [other] = await session.query(
          "SELECT id FROM finance.books WHERE owner_id = $1 AND id <> $2 AND deleted_at IS NULL LIMIT 1", [owner, book.id],
        );
        if (!other) throw new LedgerError("请至少保留一个账本");
        await lockLedger(session, book.id);
      }
      const [updated] = await session.query<Book>(
        `UPDATE finance.books SET deleted_at = CASE WHEN $3 THEN statement_timestamp() ELSE NULL END, version = version + 1
         WHERE owner_id = $1 AND id = $2 RETURNING ${bookColumns}`, [owner, book.id, command.action === "delete"],
      );
      return updated;
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505" &&
        "constraint" in error && error.constraint === "books_active_name") {
      throw new LedgerError(command.action === "restore" ? "已有同名账本，请先将现有账本改名" : "已有同名账本", 409);
    }
    throw error;
  }
}
