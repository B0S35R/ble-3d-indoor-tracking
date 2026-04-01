# BLE 3D Indoor Tracking System

A real-time indoor positioning system that estimates BLE tag locations using RSSI data and visualizes them in a 3D building environment.

---

## Overview
This project presents a real-time indoor tracking system designed for multi-floor environments using Bluetooth Low Energy (BLE). The system collects RSSI signals from multiple gateways, processes the data on the backend, and estimates tag positions using trilateration-based techniques.

The estimated positions are streamed in real-time to a web-based 3D monitoring interface, allowing users to observe tag movement, system status, and spatial distribution within a building.

---

## Key Features
- Real-time BLE tag tracking
- Multi-floor positioning with floor detection logic
- Signal filtering and smoothing for RSSI stability
- Position estimation using trilateration (2D + floor mapping)
- Real-time communication via Socket.IO
- Interactive 3D visualization using Three.js
- Dashboard for system monitoring and tag analysis
- Spatial data structure compatible with GIS concepts

---

## System Architecture
The system consists of four main components:

1. **BLE Data Source**  
   Receives RSSI signals from multiple gateways (via WebSocket)

2. **Backend Processing (Flask)**  
   - Filters and preprocesses RSSI values  
   - Performs floor detection  
   - Estimates tag position using trilateration  
   - Emits real-time results via Socket.IO  

3. **Database (SQLite)**  
   Stores tag positions, metadata, and historical tracking data  

4. **Frontend Visualization (Three.js)**  
   - Renders 3D building model  
   - Displays real-time tag positions  
   - Provides dashboard and analytics view  

---

## Technical Highlights
- RSSI noise reduction using smoothing techniques (median / filtering)
- Floor detection using signal clustering and voting mechanism
- Trilateration-based position estimation using selected gateways
- Anti-jump filtering to stabilize real-time position updates
- Real-time WebSocket pipeline (data → processing → visualization)
- Separation of computation (backend) and rendering (frontend)

---

## Tech Stack
- **Backend:** Python, Flask, Flask-SocketIO  
- **Frontend:** JavaScript, Three.js  
- **Database:** SQLite  
- **Communication:** WebSocket / Socket.IO  

---

## Project Structure
```text
backend/
  app_integrated.py        # Main backend server + pipeline
  database.py              # SQLite management
  trilateration_algorithm.py
  auth.py
  aruba_decoder.py
  websocket_server.py

frontend/
  index.html               # 3D monitor UI
  main.js                  # Three.js + real-time logic
  usage_dashboard.html
  usage_dashboard.js

docs/
  architecture.png
  workflow.png

screenshots/
  monitor.jpg
  dashboard.jpg
```

---

## My Contributions
- Designed overall system architecture and workflow  
- Developed backend pipeline for BLE data processing  
- Implemented RSSI filtering and trilateration-based positioning  
- Built real-time 3D visualization using Three.js  
- Integrated WebSocket communication for real-time updates  
- Designed dashboard for monitoring and analysis  

---

## Screenshots

| 3D Monitor | Dashboard |
|------------|----------|
| ![](screenshots/monitor.jpg) | ![](screenshots/dashboard.jpg) |

---

## System Workflow
![](docs/workflow.png)

---

## System Architecture
![](docs/architecture.png)

---

## How to Run
1. Install dependencies
    **pip install -r requirements.txt**

2. Start backend server
    **python backend/app_integrated.py**

3. Open frontend in browser and connect to backend via Socket.IO

---

## ⚠️ Notes
- Runtime files such as .db, .env, cache, and logs are excluded via .gitignore
- This repository is a cleaned version prepared for portfolio and job application purposes

---

## Future Improvements
- Full 3D trilateration (x, y, z)
- Improved movement estimation and tracking stability
- Advanced heatmap and trajectory analytics
- Calibration for different indoor environments
- Integration with GIS platforms (e.g., ArcGIS)