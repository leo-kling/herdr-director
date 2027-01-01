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


@pytest.mark.parametrize("page", ["settings", "integration"])
def test_wake_exceptions(page):
    lines = (ROOT / f"docs/{page}.md").read_text(encoding="utf-8").splitlines()
    assert any("Wake on events" in line and "mentions" in line and "away" in line.lower() and "ticket" in line
               for line in lines)
    assert "waits for you to write" not in " ".join(lines)


def test_open_questions_on_closed_tickets():
    groups = guide("docs/decisions.md").split("## Answer a question")[0]
    assert "Closing a ticket" in groups and "drop" in groups


@pytest.mark.parametrize("page", ["getting-started", "overview", "decisions"])
def test_when_the_bar_has_no_room_for_counts(page):
    text = guide(f"docs/{page}.md")
    assert "dot" in text and "page menu" in text


def test_trials_distinguish_real_agents_from_stand_ins():
    agents = guide("docs/choosing-agents.md")
    assert "tried once with stand-in devs" in agents and "stand-ins only" in agents
    integration = guide("docs/integration.md")
    assert "one account" in integration and "live lead" in integration and "GitLab" in integration
