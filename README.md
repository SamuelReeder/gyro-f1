<div align="center">

# GYRO F1

**A browser-based 3D Formula 1 simulator where your phone becomes a real F1 steering wheel.**  
Horizon-locked cockpit & T-Cam POV · 240 Hz physics · 6 real F1 circuits · zero app install.

[![Play Live](https://img.shields.io/badge/PLAY%20LIVE-samuelreeder.github.io%2Fgyro--f1-e10600?style=for-the-badge&logo=githubpages&logoColor=white)](https://samuelreeder.github.io/gyro-f1/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL-000000?style=for-the-badge&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-5-646cff?style=for-the-badge&logo=vite&logoColor=white)](https://vitejs.dev/)

</div>

---

## Highlights

- **Phone-as-Wheel Gyro Controls** — Hold horizontally in landscape; rotate ±45° for full ±180° F1 steering lock while the camera stays horizon-locked. Choose **Brake Tilt**, **2-Way Tilt**, **Thumb Sliders**, **Desktop Keyboard**, or **Bluetooth Gamepad** (PS5 / Xbox / MFi with dual-rumble).
- **6 Real F1 Circuits** — **Monza** (Italy), **Red Bull Ring** (Austria), **Spa-Francorchamps** (Belgium), **Monaco** (Monte Carlo + lit Tunnel & harbor yachts), **Silverstone GP** (UK), and **Suzuka** (Japan Figure-8 with Crossover Bridge & Ferris Wheel).
- **2026 F1 Regulation Cars & Full Vehicle Destructibility** — Authentic 1.90m 2026 silhouette (active front & 3-element rear wing with no beam wing, clearcoat PBR paint, woven carbon-fiber normal maps, driver helmet & animated gloves), **8 liveries** (4 starter + 4 unlockable prestige editions), and **3D rigid-body crash physics** where front wing halves, nose cones, sidepods, rear wings, and rolling Pirelli wheel assemblies physically break off alongside radiator steam, engine fire, and destructible AI rivals.
- **Grand Prix Career & Progression** — Race **3-Lap Grand Prix** grids (start P6 vs 5 named 2026 F1 rivals with live standings, overtakes & Podium ceremony) or **Time Attack** chasing **Bronze / Silver / Gold / Platinum** medals across all 6 tracks. Earn **XP**, climb **Super License Ranks** (`ROOKIE → WORLD CHAMPION`), collect **Credits (CR)** to unlock prestige liveries, and chase **10 achievements**.
- **Simulation Depth** — 240 Hz physics, Pirelli Soft/Medium/Hard tire thermals & wear, 2026 ERS MGU-K `+135 kW` overtake boost, Pit Wall car setup tuning (Aero, Brake Bias, Diff Lock), 5 AI rivals with slipstream tow & collisions, and Personal Best ghost car.
- **Broadcast Immersion** — **Day / Sunset / Night** lighting, **Dry / Wet** weather with 3D rain & helmet visor droplets, 4 camera angles (`T-CAM`, `COCKPIT`, `NOSE`, `CHASE`), 15s **F1 TV Instant Replay** with slow-mo, purple/green/yellow sector splits, and synthesized V6 Hybrid + Monaco tunnel echo + rival Doppler flyby audio.

---

## Controls

| Mode | Steer | Throttle / Brake | Shift / DRS / ERS / Replay |
| :--- | :--- | :--- | :--- |
| **Phone Gyro** *(default)* | Rotate phone ±45° → ±180° | Relaxed = Gas · Tilt back = Brake *(or Thumb Sliders)* | Upper-side touch paddles · Tap DRS / ERS pills |
| **Desktop** | `A` / `D` or `←` / `→` | `W` / `S` or `↑` / `↓` | `Q` / `E` shift · `F` DRS · `X` ERS · `R` TV Replay |
| **Gamepad** | Left Stick | `RT` / `LT` analog triggers | `LB` / `RB` paddles · Dual-rumble haptics |

> **Tip for iPhone / iPad:** Open the live HTTPS link in Safari, tap **Launch Session** to allow motion sensors, and use **Share → Add to Home Screen** for edge-to-edge fullscreen.

---

## Local Development

```bash
npm install
npm test          # Circuit, grid, wet launch and barrier checks
npm run dev       # Local dev server (port 5173)
npm run build     # Type-check & production build to dist/
npm run preview   # Preview production build (port 4173)
```

---

## Tech Stack

`TypeScript` · `Three.js` · `Web Audio API` · `DeviceOrientation API` · `Web Gamepad API` · `Vite`

## Circuit data and driving notes

The six plan views are adapted from [Tomislav Bacinger’s F1 circuits](https://github.com/bacinger/f1-circuits) under the [MIT license](./CIRCUIT-LICENSE.md). The game projects the layouts into local metres and samples 960 stations per lap. Elevation, banking, racing lines, runoff and buildings are approximations. The painted timing stripe is station zero. The grid sits just behind it.

Ghost and sector storage use new keys because the layouts changed. Existing career rewards are retained. Press C to cycle cameras, R for replay and T to repair. A stopped terminal wreck switches to chase view until repair or a manual camera change.
