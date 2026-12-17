from fastapi import FastAPI, HTTPException, Depends, status
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from fastapi.staticfiles import StaticFiles
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import HTMLResponse
import html
from pydantic import BaseModel
from sqlalchemy import create_engine, Column, Integer, String, Text, ForeignKey, UniqueConstraint, or_
from sqlalchemy.orm import declarative_base, sessionmaker, Session, relationship
from typing import List, Optional
from datetime import datetime, timedelta
from jose import JWTError, jwt
import os
import bcrypt


# 1.Настройки безопастности и бд
from dotenv import load_dotenv
load_dotenv()
SECRET_KEY = os.getenv("SECRET_KEY", "dev_fallback_key")
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "60"))  # сколько минут живёт токен

# Откуда разрешены запросы к API (через запятую). Нужно, когда фронт открыт с другого адреса (GitHub Pages).
# Если фронт отдаёт сам uvicorn (localhost, телефон по IP), это тот же адрес, и CORS не нужен.
CORS_ORIGINS = os.getenv(
    "CORS_ORIGINS",
    "https://ilya98931.github.io,http://localhost:8000,http://127.0.0.1:8000"
).split(",")

# База данных. В Docker путь задаётся переменной DATABASE_URL (база лежит в смонтированной папке /app/data)
SQLALCHEMY_DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./notes.db")
engine = create_engine(SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

# 2.Модели базы данных
class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    hashed_password = Column(String)
    notes = relationship("Note", back_populates="owner")


class Folder(Base):
    """Папка (проект) с заметками. У каждой папки свой отдельный граф."""
    __tablename__ = "folders"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String)
    owner_id = Column(Integer, ForeignKey("users.id"), index=True)
    __table_args__ = (UniqueConstraint("owner_id", "name"),)  # у одного пользователя имена папок не повторяются


class Note(Base):
    __tablename__ = "notes"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, index=True)
    content = Column(Text, nullable=True)
    owner_id = Column(Integer, ForeignKey("users.id"), index=True)
    # Папка, в которой лежит заметка (задаётся при создании и потом не меняется)
    folder_id = Column(Integer, ForeignKey("folders.id"), nullable=False, index=True)
    # Главная (родительская) заметка: из этого поля строится дерево «главная → подзаметки»
    parent_id = Column(Integer, ForeignKey("notes.id"), nullable=True, index=True)
    owner = relationship("User", back_populates="notes")


class NoteLink(Base):
    """Свободная связь между двумя заметками (как ссылка в Obsidian), не зависит от иерархии."""
    __tablename__ = "note_links"
    id = Column(Integer, primary_key=True, index=True)
    source_id = Column(Integer, ForeignKey("notes.id"), index=True)
    target_id = Column(Integer, ForeignKey("notes.id"), index=True)
    owner_id = Column(Integer, ForeignKey("users.id"), index=True)
    __table_args__ = (UniqueConstraint("source_id", "target_id"),)


# Внимание: create_all не добавляет новые колонки в уже существующую БД.
# После изменения схемы старый notes.db нужно удалить (миграций в MVP нет).
Base.metadata.create_all(bind=engine)


# 3.Pydantic
class UserRegister(BaseModel):
    username: str
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str


class NoteUpdate(BaseModel):
    title: str
    content: Optional[str] = None
    parent_id: Optional[int] = None  # id главной заметки или null


class NoteCreate(NoteUpdate):
    folder_id: int  # папку указываем только при создании


class NoteResponse(NoteCreate):
    id: int
    owner_id: int

    class Config:
        from_attributes = True


class FolderCreate(BaseModel):
    name: str


class FolderResponse(FolderCreate):
    id: int
    notes_count: int = 0


class LinkCreate(BaseModel):
    source_id: int
    target_id: int


class LinkResponse(LinkCreate):
    id: int

    class Config:
        from_attributes = True


class GraphNode(BaseModel):
    id: int
    title: str
    parent_id: Optional[int] = None


class GraphEdge(BaseModel):
    id: Optional[int] = None  # id связи из note_links; у рёбер-иерархии id нет
    source: int
    target: int
    type: str  # "parent" — главная → подзаметка, "link" — свободная связь


class GraphResponse(BaseModel):
    nodes: List[GraphNode]
    edges: List[GraphEdge]


# 4.Функции аутентификации
def verify_password(plain_password: str, hashed_password: str) -> bool:
    return bcrypt.checkpw(
        plain_password.encode('utf-8'),
        hashed_password.encode('utf-8')
    )


def get_password_hash(password: str) -> str:
    return bcrypt.hashpw(
        password.encode('utf-8'),
        bcrypt.gensalt()
    ).decode('utf-8')


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None):
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


oauth2_scheme = OAuth2PasswordBearer(tokenUrl="login")


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Неверные учетные данные",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception

    user = db.query(User).filter(User.username == username).first()
    if user is None:
        raise credentials_exception
    return user


def get_own_note(db: Session, note_id: int, user: User) -> Optional[Note]:
    """Заметка с таким id, если она принадлежит пользователю, иначе None."""
    return db.query(Note).filter(Note.id == note_id, Note.owner_id == user.id).first()


def get_own_folder(db: Session, folder_id: int, user: User) -> Optional[Folder]:
    """Папка с таким id, если она принадлежит пользователю, иначе None."""
    return db.query(Folder).filter(Folder.id == folder_id, Folder.owner_id == user.id).first()


def check_folder_name(db: Session, name: str, user: User, folder_id: Optional[int] = None) -> str:
    """Имя папки не пустое и не совпадает с другой папкой пользователя. Возвращает имя без пробелов по краям."""
    name = name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Название папки не может быть пустым!")
    same = db.query(Folder).filter(Folder.owner_id == user.id, Folder.name == name, Folder.id != folder_id).first()
    if same:
        raise HTTPException(status_code=400, detail="Папка с таким названием уже есть")
    return name


def check_parent(db: Session, note_id: Optional[int], folder_id: int, parent_id: Optional[int], user: User):
    """Проверяет, что главную заметку можно назначить: она своя, из той же папки, не сама заметка и не создаёт цикл."""
    if parent_id is None:
        return
    if parent_id == note_id:
        raise HTTPException(status_code=400, detail="Заметка не может быть главной для самой себя")

    parent = get_own_note(db, parent_id, user)
    if parent is None:
        raise HTTPException(status_code=404, detail="Главная заметка не найдена")
    if parent.folder_id != folder_id:
        raise HTTPException(status_code=400, detail="Главная заметка должна быть в той же папке")

    # Идём вверх по цепочке главных заметок: если встретим саму заметку — получится цикл (A → B → A)
    current = parent
    while note_id is not None and current.parent_id is not None:
        if current.parent_id == note_id:
            raise HTTPException(status_code=400, detail="Нельзя: получится цикл из главных заметок")
        current = db.get(Note, current.parent_id)

# 5.API эндпоинты
# docs_url=None: стандартную страницу Swagger заменяем своей (ниже), чтобы добавить кнопку «Назад к приложению»
app = FastAPI(title="MVP Заметки API (с JWT)", version="2.0", docs_url=None)

from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,  # только адреса из настройки CORS_ORIGINS
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def no_cache_for_frontend(request, call_next):
    # Без этого браузер может взять старый HTML/JS/CSS из кэша и не увидеть обновления фронта.
    # "no-cache" не запрещает кэш, а заставляет каждый раз сверяться с сервером (если файл не менялся — ответ 304).
    response = await call_next(request)
    if request.url.path.endswith((".html", ".js", ".css")):
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.get("/")
def root():
    return {"message": "Добро пожаловать. Используй /docs для тестирования."}


@app.get("/docs", include_in_schema=False)
def swagger_docs(back: str = ""):
    """Swagger UI с кнопкой возврата в приложение.

    Страница «О проекте» открывает /docs?back=<свой адрес>. Возвращаем только на свои адреса:
    относительный путь или сайт из CORS_ORIGINS — иначе по чужой ссылке кнопка вела бы на посторонний сайт.
    """
    # «//сайт» и «/\сайт» браузер понимает как адрес чужого сайта, поэтому их не пропускаем
    allowed = "\\" not in back and (
        (back.startswith("/") and not back.startswith("//"))
        or any(back.startswith(origin.rstrip("/") + "/") for origin in CORS_ORIGINS)
    )
    back_url = back if allowed else "/about.html"

    page = get_swagger_ui_html(openapi_url=app.openapi_url, title=f"{app.title} - Swagger UI")
    back_bar = (
        '<div style="padding:12px 20px;border-bottom:1px solid #e9ecef;font-family:sans-serif">'
        f'<a href="{html.escape(back_url, quote=True)}" style="color:#0d6efd;text-decoration:none;font-weight:600">'
        '← Назад к приложению</a></div>'
    )
    return HTMLResponse(page.body.decode().replace("<body>", "<body>" + back_bar, 1))


@app.post("/register/", status_code=201)
def register(user: UserRegister, db: Session = Depends(get_db)):
    db_user = db.query(User).filter(User.username == user.username).first()
    if db_user:
        raise HTTPException(status_code=400, detail="Пользователь уже существует")

    hashed_pwd = get_password_hash(user.password)
    new_user = User(username=user.username, hashed_password=hashed_pwd)
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return {"message": "Пользователь успешно зарегистрирован", "username": new_user.username}


@app.post("/login/", response_model=Token)
def login(form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == form_data.username).first()
    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(status_code=401, detail="Неверное имя пользователя или пароль")

    access_token = create_access_token(data={"sub": user.username})
    return {"access_token": access_token, "token_type": "bearer"}


# Папки
@app.get("/folders/", response_model=List[FolderResponse])
def read_folders(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    folders = db.query(Folder).filter(Folder.owner_id == current_user.id).order_by(Folder.name).all()
    return [
        {"id": f.id, "name": f.name, "notes_count": db.query(Note).filter(Note.folder_id == f.id).count()}
        for f in folders
    ]


@app.post("/folders/", response_model=FolderResponse, status_code=201)
def create_folder(folder: FolderCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    name = check_folder_name(db, folder.name, current_user)
    db_folder = Folder(name=name, owner_id=current_user.id)
    db.add(db_folder)
    db.commit()
    db.refresh(db_folder)
    return {"id": db_folder.id, "name": db_folder.name, "notes_count": 0}


@app.put("/folders/{folder_id}", response_model=FolderResponse)
def rename_folder(folder_id: int, folder: FolderCreate, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    db_folder = get_own_folder(db, folder_id, current_user)
    if db_folder is None:
        raise HTTPException(status_code=404, detail="Папка не найдена")
    db_folder.name = check_folder_name(db, folder.name, current_user, folder_id)
    db.commit()
    count = db.query(Note).filter(Note.folder_id == folder_id).count()
    return {"id": db_folder.id, "name": db_folder.name, "notes_count": count}


@app.delete("/folders/{folder_id}", status_code=204)
def delete_folder(folder_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    db_folder = get_own_folder(db, folder_id, current_user)
    if db_folder is None:
        raise HTTPException(status_code=404, detail="Папка не найдена")

    # Удаляем папку вместе со всеми её заметками и их связями
    note_ids = [n.id for n in db.query(Note.id).filter(Note.folder_id == folder_id).all()]
    db.query(NoteLink).filter(or_(NoteLink.source_id.in_(note_ids), NoteLink.target_id.in_(note_ids))) \
        .delete(synchronize_session=False)
    db.query(Note).filter(Note.folder_id == folder_id).delete(synchronize_session=False)
    db.delete(db_folder)
    db.commit()
    return None


# Заметки
@app.post("/notes/", response_model=NoteResponse, status_code=201)
def create_note(note: NoteCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if not note.title.strip():
        raise HTTPException(status_code=400, detail="Заголовок не может быть пустым!")
    if get_own_folder(db, note.folder_id, current_user) is None:
        raise HTTPException(status_code=404, detail="Папка не найдена")
    check_parent(db, None, note.folder_id, note.parent_id, current_user)

    db_note = Note(title=note.title, content=note.content, parent_id=note.parent_id,
                   folder_id=note.folder_id, owner_id=current_user.id)
    db.add(db_note)
    db.commit()
    db.refresh(db_note)
    return db_note


@app.get("/notes/", response_model=List[NoteResponse])
def read_notes(folder_id: Optional[int] = None, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    # ?folder_id=… — только заметки этой папки; без параметра — все заметки пользователя
    query = db.query(Note).filter(Note.owner_id == current_user.id)
    if folder_id is not None:
        query = query.filter(Note.folder_id == folder_id)
    return query.all()


# 6.Обновление заметк
@app.put("/notes/{note_id}", response_model=NoteResponse)
def update_note(
        note_id: int,
        note: NoteUpdate,
        db: Session = Depends(get_db),
        current_user: User = Depends(get_current_user)
):
    #Ищем заметку, которая принадлежит текущему пользователю
    db_note = db.query(Note).filter(
        Note.id == note_id,
        Note.owner_id == current_user.id
    ).first()

    if db_note is None:
        raise HTTPException(status_code=404, detail="Заметка не найдена")

    if not note.title.strip():
        raise HTTPException(status_code=400, detail="Заголовок не может быть пустым!")
    check_parent(db, note_id, db_note.folder_id, note.parent_id, current_user)

    # PUT заменяет заметку целиком (кроме папки — её не меняем): если parent_id не передан, связь с главной заметкой снимается
    db_note.title = note.title
    db_note.content = note.content
    db_note.parent_id = note.parent_id
    db.commit()
    db.refresh(db_note)
    return db_note


# 7.Удаление заметки
@app.delete("/notes/{note_id}", status_code=204)
def delete_note(
        note_id: int,
        db: Session = Depends(get_db),
        current_user: User = Depends(get_current_user)
):
    db_note = db.query(Note).filter(
        Note.id == note_id,
        Note.owner_id == current_user.id
    ).first()

    if db_note is None:
        raise HTTPException(status_code=404, detail="Заметка не найдена")

    # Подзаметки не удаляем — они просто становятся «верхнего уровня»
    db.query(Note).filter(Note.parent_id == note_id).update({Note.parent_id: None})
    # Все свободные связи этой заметки удаляем
    db.query(NoteLink).filter(or_(NoteLink.source_id == note_id, NoteLink.target_id == note_id)).delete()
    db.delete(db_note)
    db.commit()
    return None


# 8.Свободные связи между заметками
@app.post("/links/", response_model=LinkResponse, status_code=201)
def create_link(link: LinkCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if link.source_id == link.target_id:
        raise HTTPException(status_code=400, detail="Нельзя связать заметку саму с собой")
    source = get_own_note(db, link.source_id, current_user)
    target = get_own_note(db, link.target_id, current_user)
    if source is None or target is None:
        raise HTTPException(status_code=404, detail="Заметка не найдена")
    if source.folder_id != target.folder_id:
        raise HTTPException(status_code=400, detail="Связывать можно только заметки из одной папки")

    # Связь двусторонняя: A—B и B—A считаем одной и той же связью
    exists = db.query(NoteLink).filter(or_(
        (NoteLink.source_id == link.source_id) & (NoteLink.target_id == link.target_id),
        (NoteLink.source_id == link.target_id) & (NoteLink.target_id == link.source_id),
    )).first()
    if exists:
        raise HTTPException(status_code=400, detail="Такая связь уже есть")

    db_link = NoteLink(source_id=link.source_id, target_id=link.target_id, owner_id=current_user.id)
    db.add(db_link)
    db.commit()
    db.refresh(db_link)
    return db_link


@app.delete("/links/{link_id}", status_code=204)
def delete_link(link_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    db_link = db.query(NoteLink).filter(NoteLink.id == link_id, NoteLink.owner_id == current_user.id).first()
    if db_link is None:
        raise HTTPException(status_code=404, detail="Связь не найдена")
    db.delete(db_link)
    db.commit()
    return None


# 9.Граф: все заметки пользователя (узлы) и связи между ними (рёбра)
@app.get("/graph/", response_model=GraphResponse)
def read_graph(folder_id: Optional[int] = None, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    # ?folder_id=… — граф одной папки; без параметра — все заметки пользователя
    query = db.query(Note).filter(Note.owner_id == current_user.id)
    if folder_id is not None:
        query = query.filter(Note.folder_id == folder_id)
    notes = query.all()
    note_ids = [n.id for n in notes]
    # Связи бывают только внутри одной папки, поэтому достаточно взять связи, которые начинаются в её заметках
    links = db.query(NoteLink).filter(NoteLink.owner_id == current_user.id, NoteLink.source_id.in_(note_ids)).all()

    nodes = [{"id": n.id, "title": n.title, "parent_id": n.parent_id} for n in notes]
    edges = [{"source": n.parent_id, "target": n.id, "type": "parent"} for n in notes if n.parent_id is not None]
    edges += [{"id": l.id, "source": l.source_id, "target": l.target_id, "type": "link"} for l in links]
    return {"nodes": nodes, "edges": edges}

# Раздаём только папку static/ (HTML/CSS/JS). Корень проекта раздавать нельзя:
# иначе по HTTP доступны .env (SECRET_KEY), notes.db и исходники.
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")