# Wilga Reader - rozszerzenie Chrome / Edge

Lokalny czytnik tekstu na głos wykorzystujący model Wilga. Obsługuje zaznaczony fragment i tekst głównej części strony. Synteza odbywa się w przeglądarce, na urządzeniu użytkownika.

## Funkcje MVP

- Menu kontekstowe: „Czytaj zaznaczony tekst przez Wilgę”.
- Panel boczny z polem tekstowym, wyborem 7 polskich głosów i regulacją prędkości.
- Odczyt treści strony z elementu `article`, `main` lub `[role=main]`, z awaryjnym użyciem `document.body.innerText`.
- Kolejkowanie audio zdanie po zdaniu, pauza, wznowienie i zatrzymanie.
- Cache Storage dla plików modelu i front-endu językowego pobieranych przez Wilga.js.
- Brak backendu i brak wysyłania tekstu strony do serwera syntezy.

## Wymagania

- Node.js 20.19 lub nowszy w linii 20, Node.js 22.13 lub nowszy w linii 22 albo Node.js 24 lub nowszy.
- Chrome lub Edge w wersji obsługującej Manifest V3 i Side Panel.
- Połączenie internetowe przy pierwszym uruchomieniu, aby pobrać model i moduł językowy Wilga z Hugging Face.

## Budowanie

```bash
npm install
npm run build
```

Skrypt `prepare:wilga` pobiera `web/wilga.js` z przypiętej rewizji `21dc156d4550354d88b2d47da02da6f18b86a87c` repozytorium modelu i przygotowuje go do użycia z lokalnie bundlowanym `onnxruntime-web`. Kopiuje też pliki WASM ONNX Runtime do `public/vendor/ort/`. Kod JavaScript i runtime ONNX są dołączane do rozszerzenia; model ONNX i moduł WebAssembly front-endu językowego są pobierane z Hugging Face i buforowane przez Wilga.js. Etap budowania wymaga dostępu do Hugging Face.

## Lint i formatowanie

- `npm run lint` sprawdza utrzymywane moduły JavaScript (`.js` i `.mjs`), w tym testy i konfigurację, bez zapisu plików.
- `npm run format:check` sprawdza format tych modułów oraz `sidepanel.html`, `src/style.css` i `public/manifest.json` bez zapisu plików.
- `npm run format` zapisuje poprawiony format w tym samym zakresie.

Polecenia pomijają `src/vendor/`, `public/vendor/`, `dist/`, `node_modules/`, `.maister/` i `package-lock.json`.

## Testy jednostkowe

W świeżej kopii repozytorium przygotuj zależności i moduł Wilgi, a następnie uruchom testy:

```bash
npm ci
npm run prepare:wilga
npm test
```

Przygotowanie może pobrać przypięty kod Wilgi z Hugging Face. Po jego zakończeniu testy korzystają z lokalnych plików i nie wymagają sieci, przeglądarki ani modelu głosu.

## Instalacja w Chrome / Edge

1. Zbuduj projekt poleceniem `npm run build`.
2. Otwórz `chrome://extensions` lub `edge://extensions`.
3. Włącz „Tryb dewelopera”.
4. Wybierz „Załaduj rozpakowane” i wskaż katalog `dist`.
5. Otwórz dowolną stronę, zaznacz tekst, kliknij prawym przyciskiem i wybierz „Czytaj zaznaczony tekst przez Wilgę”.
6. Panel boczny pozwala zmienić głos i prędkość oraz odczytać całą stronę.

## Prywatność i sieć

Tekst jest przetwarzany lokalnie przez model. Rozszerzenie pobiera z `huggingface.co` pliki modelu, konfigurację i WebAssembly front-endu Wilga oraz zapisuje je w cache przeglądarki. ONNX Runtime jest bundlowany lokalnie w rozszerzeniu. Nie ma telemetrii ani własnego serwera. Strony `chrome://`, Chrome Web Store, część stron PDF i stron z restrykcyjnymi uprawnieniami mogą nie pozwalać na wstrzyknięcie skryptu odczytującego.

## Licencje i dystrybucja

Wilga Reader służy do niekomercyjnego odczytywania tekstu na głos. Licencja CC BY-NC 4.0 zezwala na korzystanie z objętych nią materiałów Wilgi wyłącznie w celach niekomercyjnych.

Licencja MIT obejmuje wyłącznie własny kod integracji Kamila Sikory. Nie obejmuje cudzego wkładu, w tym materiałów Wilgi, adaptacji kodu web/wilga.js, zasobów głosu ani zależności. Pełny tekst MIT zawiera [LICENSE](LICENSE). Autorów projektu `lion-ai/wilga`, wprowadzone zmiany oraz odrębne warunki Wilgi i bibliotek opisuje [NOTICE](NOTICE).

Po zbudowaniu rozszerzenia polecenie `npm run build` porównuje `dist/LICENSE`, `dist/NOTICE` i wymagane teksty w `dist/licenses/` z plikami źródłowymi bajt po bajcie. Zachowaj te dokumenty w każdej kopii wydania. Brak pliku, błąd odczytu lub różnica przerywa budowanie z kodem niezerowym i komunikatem wskazującym plik oraz przyczynę.

Potwierdzenie zgodności dotyczy tylko kopii dokumentów. Przed publikacją sprawdź kompletność licencji, niekomercyjny cel dystrybucji, umowy obu sklepów i prawa do redystrybucji modułu `wilga_pl.wasm`. Do przygotowania pozostają lokalna kopia modułu, przypięcie wersji głosu oraz testy offline.

## Ograniczenia obecnej wersji

- Pierwsze uruchomienie wymaga pobrania około 24 MB modelu polskiego oraz plików pomocniczych.
- „Czytaj tę stronę” korzysta z prostego heurystycznego wyboru treści, nie z pełnego parsera artykułów. Strony dynamiczne i aplikacje SPA mogą wymagać dopracowania.
- Panel boczny jest rozwiązaniem dla Chromium (Chrome/Edge); Firefox wymaga osobnego wariantu UI.
- Zatrzymanie przerywa pracę workera. Ponowne czytanie może ponownie inicjalizować model, choć pobrane pliki pozostają w cache.
- To szkielet MVP. Przed publikacją należy wykonać testy na docelowych wersjach Chrome/Edge i różnych konfiguracjach systemu.

## Źródła

- Model i dokumentacja: https://huggingface.co/lion-ai/wilga
- Kod webowy modelu pobierany podczas budowania (przypięta rewizja `21dc156d4550354d88b2d47da02da6f18b86a87c`): https://huggingface.co/lion-ai/wilga/resolve/21dc156d4550354d88b2d47da02da6f18b86a87c/web/wilga.js
- ONNX Runtime Web: https://onnxruntime.ai/docs/get-started/with-javascript/web.html
