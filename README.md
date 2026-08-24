# Daikin Air Conditioner for Homey Pro

[![Homey Apps SDK v3](https://img.shields.io/badge/Homey_Apps_SDK-v3-0097e6.svg)](https://apps-sdk-v3.developer.homey.app/)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)
[![Homey OS](https://img.shields.io/badge/Homey_OS-%3E%3D12.11.0-brightgreen.svg)](https://homey.app)

Smart, robust, and full-featured integration for **Daikin Air Conditioners and Heat Pumps** on **Athom Homey Pro**.

This application offers a **dual-driver architecture** designed to provide both sub-second local LAN control for legacy Wi-Fi adapters and official cloud integration for modern Daikin Onecta systems.

---

## 🌟 Key Features

### 1. Local Wi-Fi Control (`daikin_local`)
* **100% Offline & Local**: Direct LAN communication over HTTP REST and UDP broadcast without any cloud dependence or internet access required.
* **Instantaneous Response**: Sub-second command execution (`/aircon/set_control_info`, `/aircon/set_special_mode`).
* **Broad Hardware Compatibility**: Full support for Daikin units equipped with **BRP069A** and **BRP069B** series Wi-Fi adapters (e.g. BRP069A41, BRP069B41, BRP069B42).
* **Adaptive Polling**: Automatic transition between active mode (5s polling when AC is ON) and idle power-saving mode (30s polling when AC is OFF).
* **Energy & Power Telemetry**: Real-time compressor frequency monitoring (`cmpfreq`) for instantaneous power calculation (W) and accumulated annual energy meter (kWh).

### 2. Cloud Onecta Integration (`daikin_cloud`)
* **Official Daikin Cloud API**: Full integration with the official Daikin Onecta platform via OpenID Connect (OIDC / OAuth2).
* **Modern Hardware Support**: Complete support for **BRP069C** series adapters (e.g. BRP069C4x), modern heat pumps, and Daikin floor-standing units.
* **Smart Rate Limiting**: Built-in quota tracker respecting Daikin's 200 requests/day developer limit, with an adaptive 15-minute polling interval.
* **Seamless Authentication**: Built-in OIDC callback server (`:8443`) with automatic token renewal and single-click authentication via the Homey mobile app.

### 3. Native HVAC Categorization (`class: airconditioning`)
* Both drivers utilize the native Homey **`airconditioning`** device class (Homey OS >= 12.0.0), ensuring proper Homey tile controls, UI climate indicators, and full voice assistant compatibility (**Google Home**, **Amazon Alexa**, **Apple HomeKit**).

---

## 📊 Supported Capabilities Matrix

Each unit is dynamically probed during pairing to assign **only** the capabilities supported by the physical hardware:

| Capability | Identifier | Description | Local Driver | Cloud Driver |
| :--- | :--- | :--- | :---: | :---: |
| **Power** | `onoff` | Turn AC Unit On / Off | ✅ | ✅ |
| **Target Temperature** | `target_temperature` | Setpoint temperature (10°C – 32°C in 0.5°C steps) | ✅ | ✅ |
| **Thermostat Mode** | `thermostat_mode` | `auto`, `cool`, `dry`, `heat`, `fan` | ✅ | ✅ |
| **Indoor Temperature** | `measure_temperature` | Real-time indoor ambient temperature (°C) | ✅ | ✅ |
| **Indoor Humidity** | `measure_humidity` | Room relative humidity (%) *(where sensor is present)* | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Outdoor Temperature** | `measure_temperature.outdoor` | Outside unit sensor temperature (°C) | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Fan Speed** | `fan_mode` | `auto`, `quiet`, `1`, `2`, `3`, `4`, `5` | ✅ | ✅ |
| **3D Swing / Airflow** | `swing_mode` | `off`, `vertical`, `horizontal`, `3d` | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Powerful Mode** | `daikin_powerful_mode` | Turbo boost mode for rapid heating/cooling | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Econo Mode** | `daikin_econo_mode` | Energy-saving economy operation | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Streamer Mode** | `daikin_streamer_mode` | Daikin Flash Streamer air purification | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Energy Meter** | `meter_power` | Total cumulative electrical consumption (kWh) | ✅ *(Dynamic)* | ✅ *(Dynamic)* |
| **Instantaneous Power** | `measure_power` | Real-time electrical power consumption (W) | ✅ *(Dynamic)* | ✅ *(Dynamic)* |

---

## 🚀 Setup & Pairing Guide

### Option A: Local Wi-Fi Pairing (BRP069A/B Adapters)
1. Ensure your Homey Pro and your Daikin AC units are connected to the same local network subnet.
2. In the Homey App, go to **Devices** $\rightarrow$ **+** $\rightarrow$ Search **Daikin Air Conditioner (Local)**.
3. The app will automatically discover all local Daikin AC units via UDP broadcast.
4. Select the discovered unit and complete pairing.

### Option B: Cloud Onecta Pairing (BRP069C Adapters & Heat Pumps)
1. **Create Daikin Developer Credentials**:
   * Visit the [Daikin Developer Portal](https://developer.cloud.daikineurope.com).
   * Register a developer account and create a new **Application**.
   * Set the **Redirect URI** to: `https://<YOUR-HOMEY-IP>:8443` *(You can find this exact URI in the Homey App Settings under Daikin)*.
2. **Configure Homey**:
   * In Homey, open **More** $\rightarrow$ **Settings** $\rightarrow$ **Daikin Air Conditioner**.
   * Enter your **Client ID** and **Client Secret**, then save.
3. **Pair Cloud Devices**:
   * In the Homey App, go to **Devices** $\rightarrow$ **+** $\rightarrow$ Search **Daikin Air Conditioner (Cloud)**.
   * Log in with your Daikin Onecta credentials in the popup window.
   * Select your cloud units to add them to Homey.

---

## 🛠️ Development & Building

### Prerequisites
* [Node.js](https://nodejs.org/) (version 18 or higher)
* [Homey CLI](https://www.npmjs.com/package/homey) installed globally (`npm install -g homey`)

### Commands

```bash
# Validate app structure and publish compliance
npx homey app validate -l publish

# Run application in development mode with continuous logs
homey app run --r

# Install directly to Homey Pro
homey app install
```

---

## 📄 License & Credits

* **Author**: Simone Di Maio
* **License**: [GNU General Public License v3.0 (GPL-3.0)](LICENSE)
* **Libraries Used**:
  * [`daikin-controller`](https://www.npmjs.com/package/daikin-controller) by Apollon77
  * [`daikin-controller-cloud`](https://www.npmjs.com/package/daikin-controller-cloud) by Apollon77
