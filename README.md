# Nova

Launcher e widget per il desktop di Windows 11, in stile iPhone.

- **Ctrl+Spazio**: ricerca a tutto schermo con lo sfondo sfocato. Trova app, impostazioni di Windows e finestre aperte, fa i calcoli (`12*7+3`) e cerca sul web.
- **Widget sul desktop** con effetto vetro: orologio con secondi, anelli di CPU/GPU/RAM/SSD, musica in riproduzione, volume, azioni rapide, meteo e dock delle app.
- **Dock** che si comporta come la barra delle applicazioni: un clic apre l'app, la porta davanti o la riduce a icona. Il clic destro apre un menu per riordinare le app o toglierle.
- **Sfondo** scuro generato al primo avvio. Lo sfondo di prima si ripristina dal menu nell'area di notifica.

## Requisiti

- Windows 11 (x64)
- [Node.js](https://nodejs.org) 20 o più recente
- Facoltativo: scheda NVIDIA, per la percentuale della GPU (usa `nvidia-smi`)

## Installazione

```powershell
git clone https://github.com/andreabartoli/nova.git
cd nova
npm install
npm start
```

Se `npm install` non scarica Electron, esegui `node node_modules/electron/install.js`.

Al primo avvio Nova si aggiunge all'avvio automatico di Windows. Si disattiva dal menu nell'area di notifica (clic destro sull'icona di Nova).

## Come è fatto

| File | Cosa fa |
|---|---|
| `main.js` | finestre, scorciatoia, elenco delle app, dock, meteo, statistiche |
| `native.js` | chiamate alle API di Windows con [koffi](https://koffi.dev) (finestre, sfondo, cattura dello schermo) |
| `helper.ps1` | musica in riproduzione, volume e traffico di rete (PowerShell) |
| `catalog.js` | impostazioni di Windows e comandi cercabili |
| `ui/` | interfaccia dei widget, della ricerca e dello sfondo |

Le impostazioni si trovano in `%APPDATA%\nova\config.json`. Il meteo usa [Open-Meteo](https://open-meteo.com): la città si cambia con un clic sul suo nome nel widget.
