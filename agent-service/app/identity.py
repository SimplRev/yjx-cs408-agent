from uuid import UUID

from app.database import execute

DEFAULT_USER_ID = UUID("c508b1f1-9476-4e0d-9235-2ea979fbfc08")


async def ensure_default_user(pool):
    # Existing schemas still require the legacy password column.
    await execute(
        pool, "INSERT INTO course_user(id, username, password_hash) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
        (DEFAULT_USER_ID, "默认用户", "disabled"),
    )
