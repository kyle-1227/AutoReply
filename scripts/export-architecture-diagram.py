from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image

root = Path(__file__).resolve().parents[1]
base = root / "docs" / "产品" / "平台与插件API多店铺管理架构图"
source = base.with_suffix(".svg")
png = base.with_suffix(".png")
jpg = base.with_suffix(".jpg")
edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=edge, headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 1150}, device_scale_factor=2)
    page.goto(source.as_uri())
    page.screenshot(path=str(png))
    browser.close()

with Image.open(png) as image:
    image.convert("RGB").save(jpg, quality=95, subsampling=0)
