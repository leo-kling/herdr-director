"""Keep first-use advice in step with the limits and choices people see."""
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def guide(page):
    return " ".join((ROOT / page).read_text(encoding="utf-8").split())


@pytest.mark.parametrize("page", ["README.md", "docs/getting-started.md"])
def test_before_the_first_handoff(page):
    before, request, _ = guide(page).partition("Have a dev add")
    assert request and "first commit" in before and "dev" in before


def test_files_limits_are_visible_in_the_guide():
    overview = guide("docs/overview.md")
    assert "500 entries per folder" in overview and "5,000" in overview
