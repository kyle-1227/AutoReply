"""Run the bundled LibreTranslate service and install its selected language models."""
import argparse
import logging
import os
from pathlib import Path
import sys
from zipfile import is_zipfile


SUPPORTED = {"en", "zh", "ms", "id", "th", "vi", "tl", "zt"}


def prepare(languages):
    from argostranslate import package
    from argostranslate.sbd import MiniSBDSentencizer
    from minisbd import models as sentence_models

    # Argos sets MiniSBD's cache on import. Keep an existing installer cache usable
    # and use the same directory for both preparation and the first translation.
    cache = Path(os.environ["XDG_CACHE_HOME"]) / "minisbd"
    if cache.is_dir():
        sentence_models.cache_dir = str(cache)

    pairs = {(code, "en") for code in languages - {"en", "zh"}} | {("en", "zh")}
    installed = {(item.from_code, item.to_code) for item in package.get_installed_packages()}
    missing = pairs - installed
    if missing:
        package.update_package_index()
        available = {(item.from_code, item.to_code): item for item in package.get_available_packages()}
        for pair in sorted(missing):
            if pair not in available:
                raise RuntimeError(f"Model not found: {' -> '.join(pair)}")
            print(f"Installing language model: {' -> '.join(pair)}", flush=True)
            model = available[pair]
            # Argos reuses a cached archive even if an earlier download was interrupted.
            archive = model.download()
            if not is_zipfile(archive):
                archive.unlink(missing_ok=True)
            model.install()
    sources = {MiniSBDSentencizer.LANGUAGE_CODE_MAPPING.get(code, code) for code, _ in pairs}
    for code in sorted(sources & set(sentence_models.list_models())):
        sentence_models.get_model_file(code)


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--languages", required=True)
    parser.add_argument("--port", type=int, default=5000)
    parser.add_argument("--prepare", action="store_true")
    args = parser.parse_args()
    languages = set(args.languages.split(",")) | {"en", "zh"}
    if not languages <= SUPPORTED or not 1 <= args.port <= 65535:
        parser.error("Invalid language or port")

    args.data.mkdir(parents=True, exist_ok=True)
    os.environ.update(
        ARGOS_PACKAGES_DIR=str(args.data / "models"),
        ARGOS_MODEL_PROVIDER="OPENNMT",
        ARGOS_DEBUG="0",
        XDG_CACHE_HOME=str(args.data / "cache"),
        XDG_DATA_HOME=str(args.data / "data"),
        XDG_CONFIG_HOME=str(args.data / "config"),
    )

    prepare(languages)
    if args.prepare:
        print("Selected language models are ready.", flush=True)
        return

    from libretranslate import init
    from libretranslate.main import main

    # LibreTranslate 1.10 treats a single en -> zh model as an incomplete install
    # and downloads the reverse model on startup. Our selected pairs are ready.
    if languages == {"en", "zh"}:
        init.boot = lambda *args, **kwargs: None
    logging.getLogger("argostranslate.utils").disabled = True
    sys.argv = [sys.argv[0], "--host", "127.0.0.1", "--port", str(args.port),
                "--load-only", ",".join(sorted(languages)), "--disable-files-translation"]
    main()


if __name__ == "__main__":
    run()
