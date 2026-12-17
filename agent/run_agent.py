#!/usr/bin/env python3
"""Entry point of the Warnet client agent.

    python run_agent.py --server http://192.168.1.10:8000 --secret "your-secret"
    python run_agent.py doctor
    python run_agent.py install-autostart
"""
from warnet_agent.__main__ import main

if __name__ == "__main__":
    raise SystemExit(main())
