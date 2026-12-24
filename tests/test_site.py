"""Раздача интерфейса и защита служебных файлов."""
import pytest


def test_frontend_is_served_without_cache(client):
    response = client.get("/notes-app.html")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("path", ["/.env", "/notes.db", "/main.py", "/requirements.txt"])
def test_private_files_are_not_served(client, path):
    assert client.get(path).status_code == 404


@pytest.mark.parametrize("back", ["https://evil.example/", "//evil.example", "/\\evil.example"])
def test_docs_back_link_ignores_foreign_sites(client, back):
    page = client.get("/docs", params={"back": back}).text
    assert "evil.example" not in page
    assert 'href="/about.html"' in page
