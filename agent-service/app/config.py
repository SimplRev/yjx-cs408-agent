from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


SERVICE = Path(__file__).resolve().parents[1]
PROJECT = SERVICE.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=SERVICE / ".env", extra="ignore", hide_input_in_errors=True)

    database_dsn: SecretStr
    milvus_url: str
    milvus_token: SecretStr
    db_schema: str = "cs408_assistant"
    milvus_database: str = "default"
    deepseek_api_key: SecretStr
    deepseek_base_url: str = "https://api.deepseek.com"
    chat_model: str = "deepseek-flash"
    embedding_base_url: str = "http://127.0.0.1:11434"
    embedding_api_key: SecretStr | None = None
    embedding_model: str = "qwen3-embedding:0.6b"
    embedding_dimensions: int = Field(default=1024, gt=0)
    rerank_url: str = "http://127.0.0.1:11435/rerank"
    rerank_api_key: SecretStr | None = None
    public_origin: str = "http://127.0.0.1:8102"
    web_root: Path = PROJECT
