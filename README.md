# RescueLine

## 1. Project Overview

RescueLine is an interactive water-rescue graphics application. It uses HTML, CSS, JavaScript, Three.js, and Vite to provide a real-time 3D pool environment, animated water, rescuer movement, a rescue-ring throw, swimmer retrieval, and an illustrative post-rescue assessment sequence.

This README describes the reproducible procedure for extracting, installing, running, and verifying the application from the submitted project ZIP.

## 2. Project Structure

```text
RescueLine/
├── index.html
├── package.json
├── package-lock.json
├── README.md
└── src/
    ├── rescue-main.js
    ├── rescue-physics.js
    ├── rescue-scene.js
    └── rescue-style.css
```

## 3. System Requirements

- Node.js 20.19.0 or later, or 22.12.0 or later
- npm, included with Node.js
- A current browser with WebGL enabled

Verify Node.js and npm:

```powershell
node --version
npm --version
```

## 4. Run from the ZIP

1. Extract the ZIP to a local folder.
2. Open a terminal in the folder containing `package.json`.
3. Install dependencies and start the development server:

```powershell
npm ci
npm run dev
```

If `package-lock.json` is unavailable, run `npm install` first.

4. Open `http://127.0.0.1:5173/`, or the address printed by Vite.
5. Press `Ctrl+C` in the terminal to stop the server.

Do not open `index.html` directly. It must be served through Vite.

If port `5173` is occupied:

```powershell
npm run dev -- --port 5174
```

## 5. Production Build

```powershell
npm run build
npm run preview
```

The production build is written to `dist/`. Open the address printed by Vite, normally `http://127.0.0.1:4173/`.

## 6. Controls

| Key or action | Function |
| --- | --- |
| WASD or arrow keys | Move the rescuer |
| Shift | Sprint |
| Click the water or **Aim at swimmer** | Select an aim point |
| **Throw the lifeline** | Throw the rescue ring |
| **Reel in the swimmer** | Retrieve the swimmer |
| Space | Pause or resume |
| R or **Start again** | Reset |
| Drag / scroll | Orbit / zoom the camera |

## 7. Troubleshooting

- If the scene is blank, enable browser hardware acceleration and update graphics drivers.
- If port `5173` is occupied, use port `5174` as shown above.
- If dependency installation fails, run `Remove-Item -Recurse -Force node_modules`, then `npm ci`.
