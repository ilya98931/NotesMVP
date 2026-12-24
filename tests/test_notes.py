"""Папки, заметки, дерево, связи и граф."""


# Папки
def test_folder_create_rename_and_errors(client, user, folder):
    assert client.post("/folders/", json={"name": "Предметы"}, headers=user).status_code == 400  # повтор
    assert client.post("/folders/", json={"name": "   "}, headers=user).status_code == 400  # пустое имя
    assert client.put(f"/folders/{folder}", json={"name": "Учёба"}, headers=user).status_code == 200
    assert [f["name"] for f in client.get("/folders/", headers=user).json()] == ["Учёба"]


def test_delete_folder_with_notes_and_links(client, user, folder, add_note):
    a, b = add_note("А"), add_note("Б")
    client.post("/links/", json={"source_id": a, "target_id": b}, headers=user)
    assert client.delete(f"/folders/{folder}", headers=user).status_code == 204
    assert client.get("/graph/", headers=user).json() == {"nodes": [], "edges": []}


# Заметки
def test_note_create_update_delete(client, user, folder, add_note):
    note = add_note("Алгебра")
    changed = client.put(f"/notes/{note}", json={"title": "Геометрия", "content": "новое"}, headers=user)
    assert changed.status_code == 200
    assert changed.json()["title"] == "Геометрия"
    assert client.delete(f"/notes/{note}", headers=user).status_code == 204
    assert client.get(f"/notes/?folder_id={folder}", headers=user).json() == []


def test_empty_title(client, user, folder):
    response = client.post("/notes/", json={"title": "  ", "folder_id": folder}, headers=user)
    assert response.status_code == 400


def test_delete_note_keeps_children_and_removes_links(client, user, add_note):
    math = add_note("Математика")
    algebra = add_note("Алгебра", parent_id=math)
    physics = add_note("Физика")
    client.post("/links/", json={"source_id": math, "target_id": physics}, headers=user)

    client.delete(f"/notes/{math}", headers=user)
    graph = client.get("/graph/", headers=user).json()
    assert {n["id"]: n["parent_id"] for n in graph["nodes"]} == {algebra: None, physics: None}
    assert graph["edges"] == []


# Дерево: главная заметка
def test_note_cannot_be_its_own_parent(client, user, add_note):
    note = add_note("А")
    response = client.put(f"/notes/{note}", json={"title": "А", "parent_id": note}, headers=user)
    assert response.status_code == 400


def test_parent_cycle(client, user, add_note):
    a = add_note("А")
    b = add_note("Б", parent_id=a)
    c = add_note("В", parent_id=b)
    response = client.put(f"/notes/{a}", json={"title": "А", "parent_id": c}, headers=user)
    assert response.status_code == 400
    assert "цикл" in response.json()["detail"]


def test_parent_from_another_folder(client, user, add_note):
    other = client.post("/folders/", json={"name": "Другая"}, headers=user).json()["id"]
    a, b = add_note("А"), add_note("Б", folder_id=other)
    response = client.put(f"/notes/{a}", json={"title": "А", "parent_id": b}, headers=user)
    assert response.status_code == 400


# Свободные связи
def test_link_rules(client, user, add_note):
    other = client.post("/folders/", json={"name": "Другая"}, headers=user).json()["id"]
    a, b, c = add_note("А"), add_note("Б"), add_note("В", folder_id=other)

    def link(source, target):
        return client.post("/links/", json={"source_id": source, "target_id": target}, headers=user)

    created = link(a, b)
    assert created.status_code == 201
    assert link(a, b).status_code == 400  # повтор
    assert link(b, a).status_code == 400  # та же связь в обратную сторону
    assert link(a, a).status_code == 400  # сама с собой
    assert link(a, c).status_code == 400  # разные папки
    assert client.delete(f"/links/{created.json()['id']}", headers=user).status_code == 204


def test_graph_has_both_edge_types(client, user, folder, add_note):
    a = add_note("А")
    b = add_note("Б", parent_id=a)
    c = add_note("В")
    client.post("/links/", json={"source_id": b, "target_id": c}, headers=user)
    edges = client.get(f"/graph/?folder_id={folder}", headers=user).json()["edges"]
    assert {(e["source"], e["target"], e["type"]) for e in edges} == {(a, b, "parent"), (b, c, "link")}


# Чужие данные
def test_stranger_has_no_access(client, user, stranger, folder, add_note):
    a, b = add_note("А"), add_note("Б")
    link = client.post("/links/", json={"source_id": a, "target_id": b}, headers=user).json()["id"]

    assert client.get("/notes/", headers=stranger).json() == []
    assert client.get("/folders/", headers=stranger).json() == []
    assert client.put(f"/notes/{a}", json={"title": "взлом"}, headers=stranger).status_code == 404
    assert client.delete(f"/notes/{a}", headers=stranger).status_code == 404
    assert client.delete(f"/folders/{folder}", headers=stranger).status_code == 404
    assert client.delete(f"/links/{link}", headers=stranger).status_code == 404
    assert len(client.get("/notes/", headers=user).json()) == 2  # у владельца всё на месте


def test_stranger_cannot_use_foreign_notes(client, stranger, folder, add_note):
    """Чужую заметку нельзя связать или сделать главной, в чужую папку нельзя ничего добавить."""
    a, b = add_note("А"), add_note("Б")
    own = client.post("/folders/", json={"name": "Своя"}, headers=stranger).json()["id"]

    link = client.post("/links/", json={"source_id": a, "target_id": b}, headers=stranger)
    parent = client.post("/notes/", json={"title": "В", "folder_id": own, "parent_id": a}, headers=stranger)
    note = client.post("/notes/", json={"title": "В", "folder_id": folder}, headers=stranger)
    assert [link.status_code, parent.status_code, note.status_code] == [404, 404, 404]
    assert client.get(f"/graph/?folder_id={folder}", headers=stranger).json() == {"nodes": [], "edges": []}
