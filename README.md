# Nano Banana 3 · lokalny serwer MCP

Serwer udostępnia **22 narzędzia** dla modelu [Gemini Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3). Działa jako proces Node.js uruchamiany przez klienta MCP przez stdio. Pełne obrazy trafiają na dysk, a agent otrzymuje ścieżki, metadane i podgląd do 768 px.

**[Poradnik z przykładami JSON dla wszystkich 22 narzędzi](docs/poradnik.md)** obejmuje dobór operacji, parametry, łączenie kolejnych edycji i siedem szablonów promptów. Opisy narzędzi i pól w MCP są po angielsku. Do agenta możesz pisać po polsku.

> **Prywatność i koszty.** Serwer działa lokalnie. Podczas generowania przesyła wskazane obrazy, filmy i prompty do płatnej usługi Google. Pomoc, diagnostyka lokalna i testy automatyczne działają bez klucza i bez opłat. Sprawdź [cennik Google](https://aistudio.google.com/docs/models/gemini-nano-banana-3#pricing) przed pierwszą generacją.

## Pierwsze uruchomienie w Windows

### 1. Ustaw klucz

Utwórz klucz w [Google AI Studio](https://aistudio.google.com/api-keys) dla projektu z dostępem do płatnego Gemini API. Otwórz **Edytuj zmienne środowiskowe dla konta** w menu Start. W zmiennych użytkownika dodaj `GEMINI_API_KEY` i wklej klucz jako wartość. Zamknij i ponownie uruchom klienta MCP oraz terminal, aby odczytały nową zmienną.

Możesz też ustawić klucz w PowerShell bez wpisywania sekretu do historii poleceń.

```powershell
$secret = Read-Host "Klucz z Google AI Studio" -AsSecureString
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
[Environment]::SetEnvironmentVariable('GEMINI_API_KEY', $env:GEMINI_API_KEY, 'User')
$secret.Dispose()
Remove-Variable secret
```

Zmienna użytkownika jest dostępna dla procesów tego konta. Nie wklejaj klucza do czatu, argumentów narzędzi, repozytorium ani konfiguracji klientów. Serwer odczytuje wyłącznie `GEMINI_API_KEY` ze środowiska procesu.

### 2. Zainstaluj serwer

Jeśli serwer jest już zbudowany i zarejestrowany w Codex, przejdź do punktu 3. Na nowym komputerze potrzebujesz Node.js od 22.12 i npm. Uruchom w katalogu projektu w PowerShell.

```powershell
Set-Location "$HOME\Desktop\nano-banana-mcp"
npm.cmd run setup
npm.cmd run install:codex
codex mcp get nano-banana
```

`setup` instaluje wersje z pliku blokady i kompiluje TypeScript. `install:codex` dopisuje sekcję `[mcp_servers.nano-banana]` w pliku `config.toml` w katalogu `CODEX_HOME` lub domyślnie `~/.codex`. Instalator zachowuje pozostałe wpisy. Ponowne wywołanie nie duplikuje konfiguracji. Jeśli przeniesiesz projekt, popraw bezwzględną ścieżkę do `dist/index.js` w tej sekcji.

Codex sam uruchamia serwer. Po instalacji uruchom Codex ponownie. Standardowy limit czasu wywołania w tej konfiguracji wynosi 600 s. Serwer przerywa oczekiwanie na Google po 540 s. [Konfiguracja MCP w Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

### 3. Sprawdź instalację

```powershell
npm.cmd run smoke
npm.cmd run smoke -- --check-api
```

Pierwsze polecenie uruchamia rzeczywiste połączenie stdio, sprawdza liczbę narzędzi i wyświetla dostępne projekty. Drugie odczytuje metadane modelu z Google bez generowania obrazu. Oczekiwany wynik zawiera `"tools": 22`, `"api_key_configured": true` i po drugim teście `"api": "available"`.

W nowej rozmowie z agentem możesz użyć polecenia

> Użyj nano-banana. Wywołaj check_status i pokaż mi dostępne katalogi. Potem sprawdź przez get_capabilities, jak działa edit_masked. Nie generuj obrazu.

### 4. Pierwsza grafika

> Użyj nano-banana, aby stworzyć ikonę szklanego liścia na przezroczystym tle, PNG 1K, proporcje 1:1. Zapisz ją jako liść.png i rozpocznij sesję. Pokaż podgląd i ścieżkę.

> Kontynuuj tę sesję. Zmień kolor szkła na bursztynowy. Zachowaj sylwetkę, kadr i przezroczystość.

Oba polecenia mogą generować koszty. Jeśli chcesz sprawdzić pełny przebieg z terminala, **płatny test** `npm.cmd run smoke -- --paid-image` wykonuje jedno żądanie generacji 1K i zapisuje wynik w projekcie. Testy automatyczne go nie wywołują.

## Dobór narzędzia

| Zadanie | Narzędzia |
|---|---|
| Generowanie z tekstu, referencji lub filmu | `generate_image`, `generate_from_video` |
| Poprawki całego obrazu lub ściśle wyznaczonego obszaru | `edit_image`, `edit_masked` |
| Wektor i powiększanie | `generate_svg`, `upscale_images` |
| Przezroczyste wycięcia i rozdzielenie sceny na warstwy | `remove_background`, `segment_objects`, `split_layers` |
| Mapy instancji, głębi i normalnych powierzchni | `generate_segmentation_map`, `generate_depth_map`, `generate_normal_map` |
| Kontynuacja i usunięcie zapisanej interakcji | `continue_edit`, `delete_interaction` |
| Przetwarzanie wsadowe | `batch_submit`, `batch_list`, `batch_status`, `batch_collect`, `batch_cancel` |
| Instrukcje i diagnostyka | `get_capabilities`, `get_prompt_guide`, `check_status` |

W `get_capabilities` podaj np. `{"tool":"generate_image"}`, aby uzyskać schemat z opisami pól i działający przykład. Obsługiwane kombinacje parametrów wynikają z [dokumentacji generowania obrazów](https://aistudio.google.com/docs/image-generation). Serwer nie przełącza modelu na inny.

Klienci obsługujący MCP Prompts pokażą też siedem szablonów `nano-banana-*`. Wybierz np. `nano-banana-product` i w polu `brief` opisz produkt, materiały i kadr. Szablon poprosi agenta o przygotowanie promptu i argumentów JSON bez generowania obrazu. Te same wskazówki można pobrać narzędziem `get_prompt_guide`.

## Pliki i historia

- Początek ścieżek względnych wyznacza pierwszy folder przekazany przez klienta w MCP Roots. Możesz dołączyć katalogi przez zmienną `NANO_BANANA_ROOTS`, np. `D:\Sklep;D:\Referencje`. Podaj istniejące, bezwzględne ścieżki. Na Linux i macOS separatorem jest dwukropek.
- Gdy klient nie obsługuje Roots i nie ustawiono zmiennej, używany jest folder roboczy procesu. Dla bezpieczeństwa serwer odrzuca m.in. katalog domowy jako automatyczną bazę. Sprawdź `check_status`, zanim przekażesz plik. Ścieżki poza dozwolonymi projektami, lokalizacje sieciowe oraz przejścia przez dowiązania i punkty połączenia są blokowane.
- Standardowe wyniki znajdziesz w `generated/nano-banana/RRRR-MM-DD/`. `output_dir` pozwala wybrać katalog w projekcie. Kolizje nazw dostają przyrostek `-v2`, `-v3` itd. Faktyczny typ pliku określa odpowiedź Google. Użyj `output_format`, aby poprosić o konkretny format. Do MCP wraca jedna miniatura pierwszego dostępnego obrazu rastrowego. `preview: false` ją wyłącza.
- Materiały wejściowe mogą mieć format PNG, JPEG lub WebP. Obsługa HEIC/HEIF zależy od dekoderów Sharp. Duże obrazy i lokalne filmy są przesyłane przez [Files API](https://aistudio.google.com/docs/files). Po zwykłym wywołaniu serwer próbuje usunąć tymczasowe pliki Google. Materiały sesji i aktywnych zadań pozostawia do wygaśnięcia.
- Pojedyncze generacje używają `store=false`. Przy `start_session: true` Google zapisuje interakcję. Domyślna retencja dla płatnego projektu wynosi 55 dni, a użytkownik może ją skrócić. Przekazuj ostatni `interaction_id` jako `previous_interaction_id`. [Zasady przechowywania interakcji](https://aistudio.google.com/docs/interactions-overview#data-storage-retention).
- Opcja `search` uruchamia tymczasowy widok w przeglądarce pod prywatnym adresem `127.0.0.1`. Otwórz otrzymany `viewer_url` w ciągu 10 minut, gdy proces MCP działa. Widzisz tam wynik, cytowania i sugestie Google. Pojedynczy obraz możesz zapisać ręcznie. Widok wygasa po zamknięciu procesu. [Warunki Google Search](https://aistudio.google.com/docs/terms#grounding-with-google-search).
- [Batch API](https://aistudio.google.com/docs/batch-api) wykonuje niezależne operacje. Dla żądań poniżej 20 MB serwer wysyła dane bezpośrednio, przy większych używa JSONL. W trybie JSONL podstawą nazwy pliku wynikowego jest `key`. Zachowaj `batch_id` i pobierz wyniki po zakończeniu zadania.

## Pozostałe aplikacje

| Klient | Konfiguracja |
|---|---|
| Claude Code | Skopiuj wpis z [przykładu](examples/claude.mcp.json) do `.mcp.json` w projekcie. [Dokumentacja Claude Code](https://code.claude.com/docs/en/mcp). |
| Cursor | Skopiuj wpis z [przykładu](examples/cursor.mcp.json) do `.cursor/mcp.json` w projekcie. [Dokumentacja klienta](https://cursor.com/docs/context/mcp). |

Przykłady zakładają instalację na pulpicie użytkownika Windows. Jeśli katalog jest inny, zmień `args`. Zachowaj dotychczasowe serwery wewnątrz `mcpServers`. Dla innych klientów stdio wybierz `node`, przekaż bezwzględną ścieżkę do `dist/index.js`, udostępnij zmienną środowiskową klucza i ustaw limit 600 s.

## Rozwiązywanie problemów

| Objaw | Co sprawdzić |
|---|---|
| Brak narzędzi | Uruchom `npm.cmd run build` i `npm.cmd run smoke`. Sprawdź ścieżkę w konfiguracji i uruchom klienta ponownie. |
| `api_key_configured: false` | Zmienna musi być dostępna dla procesu klienta. Uruchom aplikację ponownie po zmianie środowiska. |
| HTTP 400 | Sprawdź obsługiwane pola i kombinacje przez `get_capabilities`. Maska musi pasować po uwzględnieniu orientacji EXIF. |
| HTTP 401 lub 403 | Sprawdź klucz, ograniczenia projektu i płatności w Google AI Studio. |
| HTTP 404 | Zweryfikuj projekt Google i identyfikator. Dla wygasłej sesji użyj `edit_image` z zapisanym obrazem. |
| HTTP 429, 503 lub timeout | Sprawdź limity, stan zadania oraz zapisane pliki. Serwer nie ponawia automatycznie kosztownych żądań. |
| Niepełny wynik | Przejrzyj `warnings` albo `items` dla zadania wsadowego. Zachowaj poprawne pliki i ponów tylko brakujące operacje. |
| Niedostępny katalog | Sprawdź `projects` przez `check_status` oraz uprawnienia do zapisu. Dodaj katalog projektu do `NANO_BANANA_ROOTS` i ponownie uruchom klienta. |

## Rozwój i testy

```powershell
npm.cmd run build
npm.cmd test
npm.cmd run smoke
```

Testy uruchamiają proces MCP w obu wersjach protokołu, sprawdzają publiczne schematy, przykłady z poradnika, obsługę plików i symulowane odpowiedzi Google. Testy korzystają z lokalnych plików tymczasowych i nie wymagają klucza. Dla standardowych operacji warstwa Google używa REST Interactions v1beta z nagłówkiem `Api-Revision: 2026-05-20`. Zadania wsadowe korzystają z `batchGenerateContent`. Zmiany w źródłach wymagają ponownego zbudowania i restartu procesu MCP.

## Licencja

Projekt jest udostępniany w modelu **Source-Available** na licencji **[PolyForm Noncommercial License 1.0.0](LICENSE)** (zobacz też [NOTICE](NOTICE)).

- **Dozwolone bez opłat:** użytek osobisty, nauka, testy, projekty hobbystyczne oraz zastosowania niekomercyjne określone w licencji.
- **Zabronione bez odrębnej licencji komercyjnej:** każde użycie komercyjne, w szczególności wykorzystywanie serwera w produktach komercyjnych i usługach SaaS, jego odsprzedaż oraz odpłatne udostępnianie (np. na marketplace'ach).
- **Użycie komercyjne:** w celu uzyskania dostępu komercyjnego skorzystaj z oficjalnej płatnej oferty autora lub napisz na adres [hello@adrianpietryga.com](mailto:hello@adrianpietryga.com) w sprawie indywidualnej licencji komercyjnej.
- **Wkład zewnętrzny (Pull Requests):** ze względu na zachowanie wyłączności praw do licencjonowania komercyjnego repozytorium nie przyjmuje zewnętrznych Pull Requestów bez uprzedniego zawarcia umowy licencyjnej (CLA).

> **Zastrzeżenie dotyczące znaków towarowych.** Jest to nieoficjalny serwer MCP, który nie jest powiązany z firmą Google ani przez nią wspierany. Nazwy *Google*, *Gemini* oraz *Nano Banana* należą do swoich właścicieli.
