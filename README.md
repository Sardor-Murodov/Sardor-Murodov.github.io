# Сайт Sardor Murodov — академическое портфолио

Статический сайт без фреймворков: HTML, CSS, один JavaScript-файл и данные в JSON.
Языки интерфейса — English, Русский, O‘zbek. Есть светлая и тёмная тема.

## Как посмотреть

* Просто откройте `index.html` двойным щелчком — сайт работает и без сервера.
* Или запустите локальный сервер (так ведут себя настоящие хостинги):

```bash
cd путь/к/сайту
python -m http.server 8000
# открыть http://localhost:8000
```

## Структура

```
index.html            главная страница-приложение (генерируется)
style.css             вся дизайн-система
script.js             маршруты, переводы, публикации, аналитика
data/                 ВСЕ данные сайта (редактируйте только их)
  profile.json        имя, должности, e-mail, ссылки профилей, метрики, CV, настройки сайта
  publications.json   публикации
  projects.json       проекты
  education.json      академический путь (хронология)
  research.json       направления исследований, галерея рисунков
  grants.json         гранты и награды
  conferences.json    конференции (пока пусто — раздел скрыт)
  documents.json      диссертации, сертификаты, презентации
  library.json        руководства и книги
  translations.json   переводы интерфейса EN / RU / UZ
  bundle.js, i18n.js  генерируются сборкой — не редактировать
content/              тексты руководств (HTML-фрагменты)
manuals/ library/     страницы руководств; PDF книг, их обложки и страницы (генерируются)
publications/         отдельная страница для каждой статьи (генерируется, для SEO)
assets/               шрифты, иконки, фото, логотипы, библиотеки KaTeX и 3Dmol
documents/            CV.pdf и другие файлы
structures/cif/       файлы CIF для 3D-просмотра
tools/build.py        сборка сайта
```

## Сборка

После любого изменения в `data/` или `content/` запустите:

```bash
python tools/build.py
```

Нужен только Python 3. Если установить Pillow (`pip install pillow`), фото автоматически
конвертируется в WebP.

Дополнительные режимы:

```bash
python tools/build.py --site-url https://ваш-домен/   # canonical, Open Graph, sitemap.xml
python tools/build.py --fetch-cif                      # скачать CIF из COD для публикаций
python tools/build.py --check-orcid                    # какие работы из ORCID ещё не на сайте
```

## Что добавить (вы обещали прислать)

| Файл | Куда положить | Что произойдёт |
|---|---|---|
| Фото `profile.jpg` | `assets/images/profile.jpg` | Сборка сделает `profile.webp` и покажет фото слева от имени |
| Логотип `logo.svg` или `logo.png` | `assets/logos/` | Логотип появится в шапке; SVG станет и иконкой вкладки |
| Светлый вариант логотипа для тёмного подвала | `assets/logos/logo-dark.svg` | Появится в подвале |
| Новое CV | `documents/CV.pdf` (заменить) | Обновите `cv.updated` в `profile.json` |
| `publications.bib` | пришлите — перенесу в `publications.json` | — |
| Научные рисунки | `assets/images/research/` + запись в `research.json → gallery` | Появится раздел «Иллюстрации» |
| CIF, XYZ, PDB | `structures/cif/2023627.cif` (имя = номер COD или id публикации) | Кнопка «Смотреть в 3D» откроет локальный файл |
| Сертификаты, презентации | `documents/certificates/`, `documents/presentations/` + записи в `documents.json` / `conferences.json` | Разделы появятся в меню «Документы» автоматически |

Пустые разделы (конференции, сертификаты) скрыты, пока в них нет записей.

## Профили и метрики

В `data/profile.json → links` впишите адреса Google Scholar, Scopus, ResearchGate и т. д.
Пустые ссылки не показываются.

Цитирования и h-index отображаются только если заполнить:

```json
"metrics": { "citations": 25, "hIndex": 3, "i10Index": 1, "source": "Google Scholar", "updated": "2027-01-10" }
```

## Добавить публикацию

Скопируйте любую запись в `publications.json` и измените поля. Обязательно:
`id` (латиница, цифры, дефисы), `title`, `authors` (у себя поставьте `"self": true`,
для автора-корреспондента `"corresponding": true`), `journal`, `year`.
Остальное по желанию: `volume`, `issue`, `pages`, `doi`, `abstract`, `keywords`,
`openAccess`, `pdf`, `supplementary`, `graphicalAbstract`, `structure` (`cod`, `ccdc`, `file`),
`elements` (металлы — подсвечиваются в таблице Менделеева).

Поле `summary` — краткое описание, написанное для сайта по метаданным Crossref.
Если хотите показывать официальные аннотации, добавьте поле `abstract` — оно заменит summary.

## Руководства и книги

* Руководство: положите HTML-фрагмент в `content/manuals/`, добавьте запись в `library.json → manuals`.
  Заголовки разделов — `<h2 id="s1"><span class="h-num">01</span>Название</h2>`.
* Книги — это PDF. Каждая книга получает свой мини-сайт: страницу `library/<книга>/` с полным
  оглавлением и фильтром тем и читалку `library/<книга>/read/` (pdf.js: содержание сбоку, поиск
  по тексту, номер страницы, масштаб, тёмные страницы, ссылки внутри книги, запоминание места).
  Чтобы заменить или добавить книгу:
  1. положите PDF в `library/<книга>/<книга>.pdf` и опишите книгу в `library.json → books`
     (`slug`, `pdf`, `title`, `subtitle`, `description`, при наличии кода — `code`);
  2. `pip install pymupdf pillow` и `python tools/prepare_books.py` — он берёт оглавление из
     закладок PDF и создаёт `data/books/<книга>.json`, `search.json` и обложку, если её нет;
  3. `python tools/build.py`.

## Домен, SEO и Google Analytics

1. Когда домен будет подтверждён, впишите его в `profile.json → site.url`
   (например `"https://sardor-murodov.uz/"`) и запустите сборку — появятся canonical-ссылки,
   Open Graph и `sitemap.xml`.
2. Google Analytics 4 (`G-YCDPV97E6S`) подключается **один раз**, после загрузки страницы и
   **не** работает на `localhost` и при открытии файла с диска. Чтобы ограничить аналитику только
   боевым доменом, впишите его в `site.productionHosts`, например `["sardor-murodov.uz"]`.
3. Переходы между разделами отправляются как отдельные `page_view`. В настройках потока GA4
   отключите «Page changes based on browser history events», чтобы не было двойного подсчёта.
4. Страница `privacy/` описывает использование аналитики (это требование условий Google Analytics).

## Хостинг

Подходит любой статический хостинг: GitHub Pages, Netlify, Cloudflare Pages или свой сервер.
Загружайте папку целиком (папки `tools/` и `content/` на сервере не обязательны).
Файл `404.html` используется GitHub Pages и Netlify автоматически.
Для скорости включите на сервере сжатие (gzip/brotli) и долгий кэш для `assets/`.

## Что проверить перед публикацией

* Краткие описания статей (`summary`) — сформулированы по данным Crossref.
* Статус проекта по редкоземельным элементам («Идёт») и период «2025 – н. в.».
* Тема бакалаврской работы — взята из CV как описание, а не как точное название.
* Переводы на узбекский язык.

## Закрытый раздел «Личные документы» (`vault/`)

Адрес: `ваш-домен/vault/`. Ссылки на него на сайте нет, поисковикам он закрыт (`noindex`).
Документы лежат на хостинге **только в зашифрованном виде** (AES-256-GCM, ключ из пароля через
PBKDF2-SHA256, 600 000 итераций). Без пароля не видно даже названий файлов. Расшифровка идёт
в браузере, пароль никуда не отправляется.

Как обновить документы:

```bash
pip install cryptography                 # один раз
python tools/encrypt_private.py          # спросит пароль два раза (не короче 12 символов)
```

* Оригиналы лежат в `private-originals/`, их список и названия на трёх языках — в
  `private-originals/documents.json`. **Эту папку никогда не загружайте на хостинг**
  (она уже в `.gitignore`). Надёжнее держать её вне папки сайта и запускать так:
  `PRIVATE_SRC=путь/к/папке python tools/encrypt_private.py` (в PowerShell:
  `$env:PRIVATE_SRC="путь"; python tools/encrypt_private.py`).
* Каждый запуск заново шифрует всё с новым паролем и заменяет содержимое `vault/`.
* Пароль восстановить нельзя. Если забудете — просто зашифруйте заново с новым.
* Страница работает по `https://` и на `http://localhost`. При открытии файла двойным щелчком
  браузер может не дать загрузить зашифрованные файлы — используйте `python -m http.server`.
