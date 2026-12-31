"""Check text before it leaves and split it at the size each service accepts."""
import re
from pathlib import Path


# A private key, the token of a Discord bot, the token of a Telegram bot.
KEY_SHAPE = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY|\b[MNO][\w-]{23,25}\.[\w-]{6}\.[\w-]{27,}|\b\d{6,12}:[\w-]{30,}")


# Common local settings that also appear in ordinary sentences.
ORDINARY = {"root", "admin", "test", "postgres", "user", "guest", "password", "secret", "default",
            "development", "example", "enabled", "disabled", "localhost"}


def sensitive(store, saved, text, connect, env_value):
    """Describe the kind of private data, never its value."""
    if re.search(r"[a-zA-Z][\w+.-]*://[^/\s@:]*:[^/\s@]+@", text):
        return "an address with a password"
    # Whatever sign follows, Markdown's _ too, but not the longer name of another folder.
    if any(re.search(re.escape(base.rstrip("/")) + r"(?![-_]*[^\W_])", text) for base in (store.root, str(Path.home()))):
        return "a private file path"
    try:
        env = store.env.read()
        names = set(saved.get("names", [])) | {c["token_env"] for c in saved["connections"] if c["token_in"] == "env_file"}
        known = [env_value(env, name) for name in names]
        known.extend(store.secrets.read(store.entry(c), "token") or "" for c in saved["connections"] if c["token_in"] == "private")
    except (OSError, ValueError) as exc:
        raise connect.Refused("Director cannot check the project's secrets. Check .env and the bot tokens.") from exc
    for name, value in re.findall(r"(?m)^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*(.*?)[ \t\r]*$", env):
        value = env_value(f"{name}={value}", name)
        protected = name in names or name.upper().endswith(("TOKEN", "KEY", "SECRET"))
        if value in ORDINARY and not protected:
            continue
        if protected or re.search(rf"(?:^|_){connect.SECRET_NAME}(?:$|_)", name, re.I) or connect.SECRET_SHAPE.search(value):
            if len(value) >= 8 and value in text or 4 <= len(value) < 8 and re.search(r"(?<!\w)" + re.escape(value) + r"(?!\w)", text):
                return f"a secret from .env (the value of {name})"
    if any(len(value) >= 8 and value in text for value in known) or any(shape.search(text) for shape in (connect.SECRET_SHAPE, KEY_SHAPE)):
        return "a secret of the project or what looks like one"
    return ""


def split(text: str, api, room: int = 0) -> list[str]:
    """At the end of a paragraph, a line or a word. A block of code goes on in the next part."""

    def size(part: str) -> int:
        return len(api.Service.quiet(part).encode("utf-16-le")) // 2
    parts = []
    while text:
        limit, end = api.LIMIT - 8 - room, len(text)  # 8: to close a block of code
        while size(text[:end]) > (api.LIMIT - room if end == len(text) else limit):
            end = min(end - 1, max(1, end * limit // size(text[:end])))
        if end < len(text):
            cut = max((at for mark in ("\n\n", "\n", " ") if (at := text.rfind(mark, end // 2, end)) > 0), default=0, key=lambda at: (text[at] == "\n", at))
            end = cut or end
        part, text = text[:end].rstrip(), text[end:].lstrip("\n" if end < len(text) else None)
        if text and part.count("```") % 2:
            part, text = part + "\n```", "```\n" + text
        parts.append(part)
    return parts
