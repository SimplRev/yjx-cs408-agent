from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app


class ExamImageTests(unittest.TestCase):
    def test_each_schema_serves_its_own_exam_images(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            filename = "2022-03-1.png"
            for folder in ("rag", "rag_practice"):
                image = root / folder / "题图" / filename
                image.parent.mkdir(parents=True)
                image.write_bytes(folder.encode())

            for schema, folder in (
                ("cs408_assistant", "rag"),
                ("cs408_practice_01234567", "rag_practice"),
            ):
                with self.subTest(schema=schema):
                    settings = SimpleNamespace(web_root=root, db_schema=schema)
                    with patch.object(app.state, "settings", settings, create=True):
                        response = TestClient(app).get(f"/materials/exam-images/{filename}")
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.content, folder.encode())
