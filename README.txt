Experience the ultimate home climate comfort with full, intelligent control over your Daikin Air Conditioners and Heat Pumps on Homey.

Whether you want lightning-fast local Wi-Fi control without internet dependencies, or full integration with modern Daikin Onecta Cloud systems, this app delivers the best of both worlds.

DUAL-DRIVER INTEGRATION

1. Local Wi-Fi Control (BRP069A & BRP069B Series)
• 100% Offline & Local: Commands execute instantly over your local network. No cloud connection or internet access required.
• Instant Responsiveness: Ultra-fast reaction times for all controls and automations.
• Smart Adaptive Polling: Automatically balances fast state updates while in operation and power-saving polling when idle.
• Energy & Power Telemetry: Estimates real-time power consumption (W) and tracks total energy usage (kWh).

2. Cloud Onecta Integration (BRP069C Series & Heat Pumps)
• Official Cloud API: Seamless integration with modern Daikin Cloud (Onecta) systems and floor-standing units.
• Rate-Limit Aware: Built-in quota protection strictly respecting Daikin's daily API limits.
• Secure Authentication: Built-in local OAuth callback server for quick, secure authentication from your Homey app.

FEATURES & CAPABILITIES

• Precise Climate Control: On/Off, Target Temperature (0.5°C steps), Modes (Auto, Cool, Dry, Heat, Fan Only).
• Fan & Airflow: Multiple fan speeds (Auto, Quiet, 1-5) and 3D Swing directions (Vertical, Horizontal, 3D).
• Special Modes: Powerful Boost, Econo energy-saving mode, and Daikin Streamer air purification.
• Ambient Monitoring: Indoor temperature, outdoor weather temperature, and indoor humidity (where hardware sensors are present).
• Home Automations: Create powerful Homey Flows to adjust your climate based on presence, temperature sensors, energy prices, or weather forecasts.
• Voice Control: Fully integrated with Google Assistant, Amazon Alexa, and Apple HomeKit as native Air Conditioners.

SUPPORTED HARDWARE

• Daikin Split units with BRP069A41, BRP069A42, BRP069B41, BRP069B42 Wi-Fi adapters (Perfera, Stylish, Emura, Comfora, etc.) via Local Wi-Fi.
• Daikin Split and Floor-standing units with BRP069C4x Wi-Fi adapters and Daikin Altherma Heat Pumps via Daikin Cloud.

SETUP & PAIRING

Local Wi-Fi Pairing:
1. Ensure your Homey and Daikin units are on the same Wi-Fi network.
2. In the Homey app, add a new device and select "Daikin Air Conditioner (Local)".
3. The app will automatically discover all units on your network. Select your unit to complete pairing.

Cloud Onecta Pairing:
1. Register a free developer account at developer.cloud.daikineurope.com and create an application.
2. Set the Redirect URI to https://<YOUR-HOMEY-IP>:8443 (displayed in Homey App Settings).
3. Enter your Client ID and Secret in Homey Settings -> Daikin Air Conditioner.
4. Add a new device in Homey, select "Daikin Air Conditioner (Cloud)", and log in.
