# Nano Banana 3 w praktyce

W rozmowie z agentem możesz po prostu napisać „Wytnij flakon z `materialy/flakon.jpg`, zachowaj przezroczyste szkło i zapisz PNG w `kampania`”. Agent dobierze narzędzie i przekaże mu argumenty. Przykłady JSON poniżej pokazują dokładne wywołania w formacie parametrów MCP `tools/call`. W formularzu pojedynczego narzędzia wklej tylko zawartość `arguments`.

**Przed pierwszym wywołaniem** sprawdź dostępne katalogi przez `check_status`. Podmień przykładowe ścieżki na własne. Ścieżki względne liczą się od pierwszego katalogu projektu. W pozostałych udostępnionych katalogach użyj ścieżek bezwzględnych. Identyfikatory sesji i zadań w przykładach są fikcyjne.

Serwer działa na komputerze. Każde generowanie, edycja, wycięcie, przygotowanie mapy i powiększenie korzysta z **płatnego API Google**. Przesyłaj tylko materiały, które możesz udostępnić Google. Cenę zależną od rozdzielczości, tekstu, analizy i wyszukiwania sprawdzisz w [cenniku modelu](https://aistudio.google.com/docs/models/gemini-nano-banana-3#pricing).

## Jak wybrać operację

| Cel | Kolejność działań |
|---|---|
| Zdjęcie do sklepu | `remove_background` → `edit_image` z nowym otoczeniem → `upscale_images` po zaakceptowaniu kadru |
| Kilka wersji tego samego projektu | `generate_image` z `start_session` → `continue_edit` z identyfikatorem wybranej wersji |
| Poprawka jednej etykiety | `edit_masked` z białym obszarem na etykiecie i czarną resztą maski |
| Osobne elementy do składania | `segment_objects` dla wybranych obiektów lub `split_layers` dla całej kompozycji z tłem |
| Edytowalny plakat | `generate_svg` → sprawdzenie PNG → otwarcie SVG w edytorze wektorowym |
| Analiza zdjęcia do pracy w 3D | `generate_depth_map` dla odległości, `generate_normal_map` dla kierunków powierzchni |
| Wiele niezależnych grafik | `batch_submit` → `batch_status` → `batch_collect` |

## Trzy narzędzia pomocnicze

### `check_status` — diagnostyka

Domyślnie działa lokalnie i sprawdza konfigurację, w tym obecność klucza. Ustaw `check_api` na `true`, aby dodatkowo zapytać Google o model. Taki test nie generuje obrazu i nie sprawdza całego procesu płatnej generacji.

```json
{"name":"check_status","arguments":{"check_api":false}}
```

### `get_capabilities` — parametry i ograniczenia

Wywołaj bez argumentów, aby przejrzeć katalog. Podaj nazwę narzędzia, kiedy potrzebujesz jego parametrów i przykładu. Ta pomoc działa bez klucza API.

```json
{"name":"get_capabilities","arguments":{"tool":"edit_masked"}}
```

### `get_prompt_guide` — pomysły na opis obrazu

Wybierz jeden z tematów `product`, `marketing`, `illustration`, `icons`, `ui`, `3d`, `editing` albo pomiń `topic` i przejrzyj wszystkie. Narzędzie działa lokalnie.

```json
{"name":"get_prompt_guide","arguments":{"topic":"product"}}
```

## Ustawienia wspólne

Każda operacja ma własny zestaw pól. Sprawdź go przez `get_capabilities`, zanim przeniesiesz ustawienia z innego narzędzia. Serwer odrzuca nieznane pola.

| Pole | Jak dobrać wartość |
|---|---|
| `image_size` | Zacznij od domyślnego `1K`. Po zaakceptowaniu projektu wybierz `2K`, `4K` lub `8K`. Powiększanie domyślnie używa `2K`. |
| `aspect_ratio` | Szerokość do wysokości. Dostępne są `1:1`, `1:4`, `1:8`, `2:3`, `3:2`, `3:4`, `4:1`, `4:3`, `4:5`, `5:4`, `8:1`, `9:16`, `16:9` i `21:9`. Pomiń, aby model dobrał kadr. |
| `thinking_level` | `minimal` dla szybkich prób, domyślne `medium` do codziennej pracy, `high` do złożonych kompozycji i gęstych scen. |
| `background` | `auto` uwzględnia opis i przezroczystość wejścia. `opaque` ustala nieprzezroczyste tło. `transparent` wymaga PNG. |
| `output_format` | `auto`, `png` lub `jpeg`. Wybierz `png` dla bezstratnego wyniku. Sama końcówka nazwy pliku nie ustala formatu. |
| `response_mode` | `image` zwraca obrazy. Dla ilustrowanej instrukcji wybierz `image_and_text` i poproś o tekst między ilustracjami. |
| `include_intermediate` | `true` udostępnia osobno szkice lub podsumowania, jeżeli Google je zwróci. Domyślnie wyłączone. |
| `output_dir`, `filename` | Domyślny katalog to `generated/nano-banana/RRRR-MM-DD`. W `filename` podaj samą nazwę. Przy kolizji powstaje kolejna wersja, np. `flakon-v2.png`. |
| `preview` | Domyślnie klient otrzymuje podgląd o dłuższym boku do 768 px. Przy `false` zachowujesz pliki pełnej jakości bez przesyłania miniatury. |

Google definiuje poziomy rozdzielczości przez powierzchnię obrazu. Przykładowo `8K` przy proporcji `16:9` daje 10880 × 6120 px. Sprawdź rzeczywiste wymiary w odpowiedzi. Liczba grafik może się różnić od podanej w opisie. Szczegóły zawiera [tabela rozdzielczości Google](https://aistudio.google.com/docs/image-generation#aspect-ratios-and-image-size).

### Jak czytać wynik

- W `files` znajdziesz ścieżki zapisanych plików, typy MIME, rozmiary w bajtach oraz wymiary grafik rastrowych. Do kolejnego wywołania skopiuj rzeczywistą wartość `path`, zwłaszcza gdy istnieje już kilka wersji.
- W `sequence` sprawdzisz kolejność tekstów i obrazów, w `intermediate` ewentualne materiały robocze, a w `warnings` informacje o brakujących elementach lub problemach z zapisem.
- Pole `usage` zawiera dane o zużyciu zwrócone przez Google. `estimated_cost_usd` to szacunek bez opłat za wyszukiwanie. Sprawdź `estimate_basis`, aby ustalić, na jakich danych się opiera.
- Zapisana sesja zwraca `interaction_id`. Przenieś go do `previous_interaction_id` następnego wywołania.

## Generowanie i edycja

### `generate_image` — nowy obraz

Podaj opis i ewentualnie do 14 uporządkowanych obrazów w `reference_images`. Wskaż rolę każdego z nich. Google podaje jako granice wysokiej zgodności do 10 obiektów i do 4 postaci. Poniższe wywołanie zaczyna sesję, aby można było później zmienić światło.

```json
{
  "name": "generate_image",
  "arguments": {
    "prompt": "Studyjne zdjęcie flakonu z obrazu 1. Zachowaj jego proporcje i napis. Z obrazu 2 wykorzystaj tylko marmur jako podstawę. Miękkie światło z lewej, ujęcie na wysokości etykiety.",
    "reference_images": ["materialy/flakon.jpg", "materialy/marmur.png"],
    "aspect_ratio": "4:5",
    "image_size": "2K",
    "output_format": "png",
    "output_dir": "kampania",
    "filename": "flakon.png",
    "start_session": true
  }
}
```

**Wyszukiwanie Google** jest opcjonalne w `generate_image`, `edit_image` i `generate_from_video`. Ustaw `search` na `web` dla aktualnych informacji, `images` dla odniesień wizualnych albo `both` dla obu. Domyślną wartością jest `off`. Zdjęcia rzeczywistych osób z wyszukiwarki nie są obsługiwane jako źródła obrazu.

Przy włączonym wyszukiwaniu otwórz adres z `viewer_url` w przeglądarce na tym samym komputerze. Widok jest dostępny przez 10 minut, o ile serwer MCP nadal działa. Obejrzysz tam wynik wraz z dostarczonymi przez Google źródłami i sugestiami. Możesz ręcznie zapisać pojedynczy wynik. Ten tryb nie zapisuje automatycznie grafik w projekcie. Nie łącz go z sesją, materiałami pośrednimi ani przetwarzaniem wsadowym. Obowiązują [zasady wyświetlania Google Search](https://aistudio.google.com/docs/terms#grounding-with-google-search).

### `edit_image` — zmiana istniejącego obrazu

Wskaż plik bazowy oraz elementy, które mają pozostać bez zmian. Możesz dodać do 13 referencji. Jeśli ważna jest dokładna granica poprawki, wybierz `edit_masked`.

```json
{
  "name": "edit_image",
  "arguments": {
    "image": "kampania/flakon.png",
    "prompt": "Zmień barwę szkła na bursztynową. Zachowaj napis, kadr, proporcje i kierunek cienia.",
    "output_format": "png",
    "output_dir": "kampania",
    "filename": "bursztyn.png"
  }
}
```

### `edit_masked` — zmiana w wyznaczonym miejscu

Przygotuj czarno-białą maskę PNG. Biel powyżej 127 wyznacza obszar edycji, pozostałe piksele są chronione. Potrzebny jest co najmniej jeden biały piksel. Po uwzględnieniu orientacji EXIF wymiary maski i obrazu muszą być identyczne. Plik bazowy powinien mieścić się w zakresie od 512 × 512 px do limitu poziomu 2K, z proporcjami od 1:8 do 8:1. Zobacz [wymagania masek Google](https://aistudio.google.com/docs/image-generation#hard-mask-editing).

```json
{
  "name": "edit_masked",
  "arguments": {
    "image": "kampania/flakon.png",
    "mask": "materialy/maska-korka.png",
    "prompt": "Zamień korek na matowe drewno dębowe. Dopasuj kierunek światła do szkła.",
    "image_size": "2K",
    "output_dir": "kampania",
    "filename": "korek.png"
  }
}
```

### `generate_from_video` — plakat lub miniatura z filmu

Pole `video` przyjmuje ścieżkę do lokalnego filmu albo publiczny adres HTTPS z YouTube. Obsługiwane rozszerzenia to MP4, MPEG, MOV, AVI, FLV, MPG, WebM, WMV, 3GP i 3GPP. Lokalny film trafia do [Google Files API](https://aistudio.google.com/docs/files). Limit pojedynczego pliku wynosi 2 GB. Efektem jest grafika na podstawie filmu. Konkretna klatka może służyć jako inspiracja, a jej dokładne skopiowanie nie jest gwarantowane.

```json
{
  "name": "generate_from_video",
  "arguments": {
    "video": "materialy/pokaz.mp4",
    "prompt": "Stwórz miniaturę filmu z momentu odsłonięcia flakonu. Zostaw po lewej ciemne miejsce na tytuł.",
    "aspect_ratio": "16:9",
    "filename": "miniatura"
  }
}
```

### `generate_svg` — grafika z edytowalnym tekstem

Poproś o konkretne grupy elementów i podaj tekst w cudzysłowie. Model zwraca SVG wraz ze spłaszczonym podglądem PNG. To operacja jednoturowa, bez wyszukiwarki. Sprawdź tekst i dostępność fontów po otwarciu pliku w edytorze.

```json
{
  "name": "generate_svg",
  "arguments": {
    "prompt": "Plakat w dwóch kolorach. Oddzielne grupy dla okręgu, linii horyzontu i tekstu. Edytowalny tytuł „CICHA NOC” u góry.",
    "aspect_ratio": "3:4",
    "filename": "plakat"
  }
}
```

### `upscale_images` — większa rozdzielczość przy zachowaniu kadru

Wybierz listę od 1 do 14 plików w `images` albo `previous_interaction_id` zapisanej tury. Pomiń prompt, proporcje, wyszukiwanie i poziom analizy. Wyniki odpowiadają kolejności wejść. Dla pliku 1K, który ma trafić do 8K, wykonaj najpierw powiększenie do 2K, po czym użyj ścieżki otrzymanego pliku w drugim wywołaniu.

```json
{
  "name": "upscale_images",
  "arguments": {
    "images": ["kampania/flakon.png", "kampania/korek.png"],
    "image_size": "4K",
    "output_dir": "kampania/druk",
    "output_format": "png"
  }
}
```

Każdy bok musi mieć od 16 do 16 384 px, powierzchnia do 8192² pikseli, proporcje od 1:8 do 8:1. Dla 8K wymagane jest ponad 2048 pól 32 × 32 px lub dłuższy bok co najmniej 4096 px. Bardzo małe obrazy mogą osiągnąć mniej pikseli niż nominalny poziom docelowy. Sprawdź [reguły powiększania](https://aistudio.google.com/docs/image-generation#direct-upsampling-rules).

## Wycinanie i warstwy

### `remove_background` — jeden główny obiekt

Wynikiem jest PNG z kanałem alfa. Przy szkle, włosach lub cienkich elementach wskaż, które detale zachować.

```json
{
  "name": "remove_background",
  "arguments": {
    "image": "materialy/flakon.jpg",
    "prompt": "Zachowaj półprzezroczyste szkło, krawędzie i korek. Usuń cień na stole.",
    "output_dir": "kampania",
    "filename": "wyciety.png"
  }
}
```

### `segment_objects` — wybrane elementy sceny

W `image` podaj czysty oryginał. Jeśli wybór jest niejednoznaczny, w `markup_image` wskaż kopię z zakreśleniami. Wymień obiekty w oczekiwanej kolejności. Narzędzie zwraca wycięcia RGBA.

```json
{
  "name": "segment_objects",
  "arguments": {
    "image": "materialy/polka.jpg",
    "markup_image": "materialy/polka-oznaczenia.png",
    "prompt": "Wytnij osobno zaznaczoną butelkę, a następnie zaznaczone pudełko. Pomiń czerwone obwódki.",
    "thinking_level": "high"
  }
}
```

### `split_layers` — rozłożenie kompozycji

Wybierz od 3 do 6 warstw łącznie z tłem. Pierwsza to odtworzone tło, kolejne zawierają obiekty na przezroczystym płótnie. Nakładaj je w kolejności wyników, bez przycinania. Model uzupełnia zasłonięte obszary, więc po złożeniu sprawdź szczególnie kontury i tło. Tekst na tych warstwach jest rastrowy.

```json
{
  "name": "split_layers",
  "arguments": {
    "image": "materialy/reklama.png",
    "layers": 4,
    "prompt": "Od tyłu do przodu wydziel ścianę, postument, flakon i napis.",
    "thinking_level": "high",
    "output_dir": "kampania/warstwy"
  }
}
```

## Mapy RGB

Każda mapa powstaje z jednego obrazu i jest zapisywana jako bezstratny PNG. Do obróbki wykorzystaj oryginalny plik. Miniatura może zmienić kolory i rozmiar. Przed zastosowaniem sprawdź zgodność wymiarów i położenia pikseli. [Dokumentacja map Google](https://aistudio.google.com/docs/image-generation#promptable-dense-visual-perception) opisuje sposób kodowania.

### `generate_segmentation_map` — odróżnianie egzemplarzy

Każdy wskazany obiekt otrzymuje osobny płaski kolor. Oddziel kolory, aby uzyskać maski poszczególnych obiektów. Przed `edit_masked` zamień wybrany kolor na biel, resztę na czerń.

```json
{"name":"generate_segmentation_map","arguments":{"image":"materialy/polka.jpg","prompt":"Oznacz osobno każdą butelkę. Tło i półki pozostaw czarne.","thinking_level":"high"}}
```

### `generate_depth_map` — odległość od kamery

Model szacuje głębię zakodowaną w skali barwnej. Określ, czy szyba ma zatrzymywać pomiar. Wynik może pomóc przy dobieraniu rozmycia tła. Wartości są przybliżone.

```json
{"name":"generate_depth_map","arguments":{"image":"materialy/witryna.jpg","prompt":"Pomiń szybę i odbicia. Oszacuj odległość przedmiotów za witryną."}}
```

### `generate_normal_map` — kierunek powierzchni

Kolory kodują kierunki normalnych w układzie kamery. Przy przenoszeniu do programu 3D sprawdź jego konwencję osi. W opisie rozróżnij geometrię materiału i nadruk.

```json
{"name":"generate_normal_map","arguments":{"image":"materialy/tkanina.jpg","prompt":"Odwzoruj fałdy materiału. Ignoruj nadruk i cienie."}}
```

## Kolejne poprawki w sesji

Domyślnie pojedyncze wywołanie używa `store=false`. Aby wrócić do kontekstu, włącz `start_session: true` już podczas pierwszej generacji. Google przechowuje zapisaną interakcję na koncie płatnym domyślnie przez 55 dni, a ustawienia projektu mogą ten czas skrócić. Zobacz [zasady przechowywania interakcji](https://aistudio.google.com/docs/interactions-overview#data-storage-retention).

### `continue_edit` — następna wersja

Podstaw identyfikator z wybranej generacji. Przy kolejnych poprawkach używaj najnowszego identyfikatora. Ustawienia jakości i formatu podawaj ponownie. Jeżeli sesja wygasła, możesz skorzystać z `edit_image` na zapisanym pliku.

```json
{
  "name": "continue_edit",
  "arguments": {
    "previous_interaction_id": "id-pierwszej-generacji",
    "prompt": "Zmiękcz światło z lewej. Zachowaj marmur, tekst na flakonie i kadr.",
    "image_size": "2K",
    "aspect_ratio": "4:5",
    "output_format": "png",
    "output_dir": "kampania",
    "filename": "swiatlo.png"
  }
}
```

### `delete_interaction` — usunięcie zapisanej interakcji

Operacja trwale usuwa wskazaną interakcję z Google. Wskaż dokładny identyfikator tury, którą chcesz usunąć. Lokalne pliki pozostaną na dysku.

```json
{"name":"delete_interaction","arguments":{"interaction_id":"id-pierwszej-generacji"}}
```

## Praca wsadowa

[Batch API](https://aistudio.google.com/docs/batch-api#image-generation) nadaje się do zadań, które mogą poczekać. Google zakłada realizację w ciągu 24 godzin. Każde żądanie jest niezależne. Jeżeli druga operacja wymaga pliku z pierwszej, najpierw pobierz pierwszy wynik.

### `batch_submit` — wysłanie serii

Każdy element ma unikalny `key` z liter angielskich, cyfr, łączników i podkreśleń, nazwę jednej z 12 operacji graficznych oraz jej argumenty. Pomiń sesje, wyszukiwanie, materiały pośrednie, `output_dir` i `preview`. Katalog oraz podgląd wybierzesz podczas pobierania. Mniejsze zgłoszenia trafiają do Google bezpośrednio, większe w pliku JSONL. Zapisz zwrócony `batch_id`.

```json
{
  "name": "batch_submit",
  "arguments": {
    "display_name": "Kampania grudniowa",
    "requests": [
      {
        "key": "post",
        "tool": "generate_image",
        "arguments": {
          "prompt": "Zimowy las o poranku, widok z góry, ścieżka w środku kadru.",
          "aspect_ratio": "4:5"
        }
      },
      {
        "key": "baner",
        "tool": "edit_image",
        "arguments": {
          "image": "materialy/las.jpg",
          "prompt": "Dodaj delikatny śnieg. Pozostaw lewą stronę wolną na napis.",
          "aspect_ratio": "16:9"
        }
      }
    ]
  }
}
```

### `batch_list` — odzyskanie identyfikatora

Odszukaj zadanie po nazwie. Jeżeli wynik zawiera `next_page_token`, przekaż jego wartość w `page_token` kolejnego wywołania.

```json
{"name":"batch_list","arguments":{"page_size":10}}
```

### `batch_status` — sprawdzenie stanu

Sprawdź stan i liczniki. Samo zapytanie o stan nie zapisuje obrazów. Gdy zadanie nadal trwa, wróć do niego później bez ponownego zlecania.

```json
{"name":"batch_status","arguments":{"batch_id":"batches/123456"}}
```

### `batch_collect` — pobranie

Po zakończeniu pobierz wyniki i sprawdź wpisy według `key`. Gdy część operacji zawiedzie, ponów tylko błędne elementy. Dla wielu obrazów wyłącz podgląd.

```json
{"name":"batch_collect","arguments":{"batch_id":"batches/123456","output_dir":"kampania/grudzien","preview":false}}
```

### `batch_cancel` — przerwanie trwającej pracy

Wyślij żądanie anulowania, a następnie sprawdź `batch_status`. Zrealizowane operacje mogą zostać rozliczone.

```json
{"name":"batch_cancel","arguments":{"batch_id":"batches/123456"}}
```

## Siedem szablonów do pola `prompt`

Zastąp elementy w nawiasach własnymi danymi. Gdy napis ma pojawić się na grafice, wpisz dokładny tekst z polskimi znakami i sprawdź go na gotowym obrazie.

| Temat | Szablon |
|---|---|
| Produkt · `product` | Sfotografuj [produkt] na [podłoże]. Ujęcie [kąt], światło [kierunek i miękkość]. Pokaż fakturę [materiał]. Zachowaj proporcje i dokładny napis „[etykieta]”. |
| Marketing · `marketing` | Zaprojektuj [format] dla [odbiorcy]. Umieść [produkt] w prawej części kadru. Po lewej zostaw [procent] wolnej przestrzeni. Nagłówek „[tekst]” ma być czytelny na telefonie. |
| Ilustracja · `illustration` | Zilustruj [scena] techniką [technika]. Na pierwszym planie [obiekt], w tle [otoczenie]. Ogranicz paletę do [kolory]. Podkreśl [nastrój] światłem [rodzaj]. |
| Ikony · `icons` | Utwórz pojedynczą ikonę [symbol] czytelną w [rozmiar] px. Użyj [grubość] obrysu i [promień] zaokrąglenia. Wyśrodkuj symbol z równym marginesem. |
| Interfejs · `ui` | Zaprojektuj widok [ekran] dla [urządzenie]. Najważniejsza czynność to „[akcja]”. Ułóż [sekcje] według priorytetu. Pokaż stan [stan] i zastosuj [kolory marki]. |
| 3D · `3d` | Pokaż [obiekt] z [materiał] w ujęciu [kamera]. Ustaw główne światło [pozycja], dodatkowe odbicie [kolor]. Powierzchnia ma [cechy], krawędzie [wykończenie]. |
| Edycja · `editing` | Zmień tylko [element] w [miejsce] na [zamiennik]. Zachowaj [lista cech]. Dopasuj perspektywę, światło i cień do [punkt odniesienia]. |
