"""Ensure the repository root is importable for ``ml_service.*`` imports."""
import os
import sys

sys.path.insert(
    0,
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")),
)
