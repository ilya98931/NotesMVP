from fastapi import FastAPI, HTTPException, Depends, status
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from fastapi.staticfiles import StaticFiles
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
ACCESS_TOKEN_EXPIRE_MINUTES = 30

# База данных
SQLALCHEMY_DATABASE_URL = "sqlite:///./notes.db"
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


class Note(Base):
    __tablename__ = "notes"
    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, index=True)
    content = Column(Text, nullable=True)
    owner_id = Column(Integer, ForeignKey("users.id"), index=True)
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


class NoteCreate(BaseModel):
    title: str
    content: Optional[str] = None
    parent_id: Optional[int] = None  # id главной заметки или null


class NoteResponse(NoteCreate):
    id: int
    owner_id: int

    class Config:
        from_attributes = True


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
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=15))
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


def check_parent(db: Session, note_id: Optional[int], parent_id: Optional[int], user: User):
    """Проверяет, что главную заметку можно назначить: она своя, не сама заметка и не создаёт цикл."""
    if parent_id is None:
        return
    if parent_id == note_id:
        raise HTTPException(status_code=400, detail="Заметка не может быть главной для самой себя")

    parent = get_own_note(db, parent_id, user)
    if parent is None:
        raise HTTPException(status_code=404, detail="Главная заметка не найдена")

    # Идём вверх по цепочке главных заметок: если встретим саму заметку — получится цикл (A → B → A)
    current = parent
    while note_id is not None and current.parent_id is not None:
        if current.parent_id == note_id:
            raise HTTPException(status_code=400, detail="Нельзя: получится цикл из главных заметок")
        current = db.get(Note, current.parent_id)

# 5.API эндпоинты
app = FastAPI(title="MVP Заметки API (с JWT)", version="2.0")

from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  #Разрешаем запросы с любого источника
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
def root():
    return {"message": "Добро пожаловать. Используй /docs для тестирования."}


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


@app.post("/notes/", response_model=NoteResponse, status_code=201)
def create_note(note: NoteCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if not note.title.strip():
        raise HTTPException(status_code=400, detail="Заголовок не может быть пустым!")
    check_parent(db, None, note.parent_id, current_user)

    db_note = Note(title=note.title, content=note.content, parent_id=note.parent_id, owner_id=current_user.id)
    db.add(db_note)
    db.commit()
    db.refresh(db_note)
    return db_note


@app.get("/notes/", response_model=List[NoteResponse])
def read_notes(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    notes = db.query(Note).filter(Note.owner_id == current_user.id).all()
    return notes


# 6.Обновление заметк
@app.put("/notes/{note_id}", response_model=NoteResponse)
def update_note(
        note_id: int,
        note: NoteCreate,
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
    check_parent(db, note_id, note.parent_id, current_user)

    # PUT заменяет заметку целиком: если parent_id не передан, связь с главной заметкой снимается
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
    if get_own_note(db, link.source_id, current_user) is None or get_own_note(db, link.target_id, current_user) is None:
        raise HTTPException(status_code=404, detail="Заметка не найдена")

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
def read_graph(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    notes = db.query(Note).filter(Note.owner_id == current_user.id).all()
    links = db.query(NoteLink).filter(NoteLink.owner_id == current_user.id).all()

    nodes = [{"id": n.id, "title": n.title, "parent_id": n.parent_id} for n in notes]
    edges = [{"source": n.parent_id, "target": n.id, "type": "parent"} for n in notes if n.parent_id is not None]
    edges += [{"id": l.id, "source": l.source_id, "target": l.target_id, "type": "link"} for l in links]
    return {"nodes": nodes, "edges": edges}

# Раздаём только папку static/ (HTML/CSS/JS). Корень проекта раздавать нельзя:
# иначе по HTTP доступны .env (SECRET_KEY), notes.db и исходники.
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")