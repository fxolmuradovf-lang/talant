#!/usr/bin/env python3
"""
Namunaviy (demo) "Q" papkasini yaratadi - haqiqiy ma'lumotlarga tegmasdan
sayt va update.py ni sinab ko'rish uchun.

    python make_demo_data.py ./demo_Q

Yaratiladi: "Baza yangi struktura.xlsx" + har xil formatdagi fayllar
(.docx ichida rasm, .doc, .rtf, .jpg, .png, rasmsiz fayl, faylsiz odam).
"""

from __future__ import annotations

import io
import os
import random
import sys
import zipfile

from openpyxl import Workbook
from PIL import Image, ImageDraw

NAMES = [
    "Холмуродов Шохрух Абдуллаевич",
    "Каримова Нилуфар Рустамовна",
    "Yusupov Bekzod Alisherovich",
    "Тошматов Ойбек Жўраевич",
    "Абдуллаева Гулнора Шавкатовна",
    "Рахимов Фаррух Ғайратович",
    "Sultonova Madina Baxtiyorovna",
    "Эргашев Дилшод Нодирович",
]

EDUCATION = [
    "Тошкент давлат иқтисодиёт университети, 2012 йил, «Банк иши» мутахассислиги бўйича бакалавр; "
    "Ўзбекистон Республикаси Банк-молия академияси, 2016 йил, магистр даражаси; "
    "2019 йилда Германиядаги Frankfurt School of Finance & Management да малака ошириш курсини тамомлаган.",
    "Тошкент архитектура-қурилиш институти, 2008 йил, «Иқтисодиёт ва бошқарув» йўналиши бўйича бакалавр.",
    "Toshkent axborot texnologiyalari universiteti, 2015, informatika va axborot texnologiyalari; "
    "2021 yilda Data Science bo'yicha qo'shimcha malaka oshirgan.",
]

POS = [
    ("Марказий банк", "Ахборот технологиялари департаменти", "Бошқарма бошлиғи"),
    ("Марказий банк", "Пул-кредит сиёсати департаменти, таҳлил ва прогнозлаштириш бошқармаси", "Бош мутахассис"),
    ("Ҳудудий бош бошқарма", "Назорат ва тафтиш бўлими", "Етакчи мутахассис"),
]


def portrait(seed: int, size=(600, 800)) -> Image.Image:
    rnd = random.Random(seed)
    img = Image.new("RGB", size, (rnd.randint(180, 235), rnd.randint(190, 235), rnd.randint(200, 240)))
    d = ImageDraw.Draw(img)
    cx, cy = size[0] // 2, int(size[1] * 0.34)
    r = int(size[0] * 0.22)
    skin = (rnd.randint(200, 240), rnd.randint(170, 205), rnd.randint(140, 175))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=skin)
    d.ellipse([cx - int(r * 2.0), cy + r, cx + int(r * 2.0), size[1] + r], fill=(rnd.randint(40, 90),) * 3)
    d.text((14, size[1] - 26), f"demo #{seed}", fill=(90, 90, 90))
    return img


def jpeg(img: Image.Image, q=88) -> bytes:
    b = io.BytesIO()
    img.save(b, "JPEG", quality=q)
    return b.getvalue()


def png(img: Image.Image) -> bytes:
    b = io.BytesIO()
    img.save(b, "PNG")
    return b.getvalue()


DOCX_CT = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"""

DOCX_ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""


def make_docx(path: str, images: list[tuple[str, bytes]], text: str):
    """images = [(filename, bytes)] in the order the body should reference them."""
    rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">']
    body = [f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"]
    for i, (fn, _) in enumerate(images, start=1):
        rels.append(
            f'<Relationship Id="rId{i}" '
            f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
            f'Target="media/{fn}"/>'
        )
        body.append(
            "<w:p><w:r><w:drawing><wp:inline><a:graphic "
            'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            "<a:graphicData><pic:pic "
            'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:blipFill><a:blip r:embed="rId{i}"/></pic:blipFill>'
            "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
        )
    rels.append("</Relationships>")

    doc = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
        "<w:body>" + "".join(body) + "</w:body></w:document>"
    )

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", DOCX_CT)
        z.writestr("_rels/.rels", DOCX_ROOT_RELS)
        z.writestr("word/document.xml", doc)
        z.writestr("word/_rels/document.xml.rels", "".join(rels))
        for fn, data in images:
            z.writestr(f"word/media/{fn}", data)


def make_rtf(path: str, image: bytes):
    hexed = image.hex()
    chunks = "\n".join(hexed[i : i + 128] for i in range(0, len(hexed), 128))
    with open(path, "w", encoding="latin-1") as fh:
        fh.write(r"{\rtf1\ansi\deff0 {\fonttbl{\f0 Times New Roman;}}" "\n")
        fh.write(r"\f0\fs24 Ma'lumotnoma\par" "\n")
        fh.write(r"{\pict\jpegblip\picw600\pich800 " + chunks + "}\n")
        fh.write(r"\par Tugadi.}" "\n")


def make_fake_doc(path: str, image: bytes):
    """Old-style .doc: OLE-ish header + junk + an embedded JPEG, like the real
    thing looks to a byte scanner."""
    with open(path, "wb") as fh:
        fh.write(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 504)
        fh.write(b"Word.Document.8" + b"\x00" * 200)
        fh.write(os.urandom(2048))
        fh.write(image)
        fh.write(b"\x00" * 512)


def main():
    out = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "demo_Q")
    os.makedirs(out, exist_ok=True)

    wb = Workbook()
    ws = wb.active
    ws.title = "Baza"
    ws["C1"], ws["D1"], ws["E1"] = "Ташкилот", "Бўлим", "Лавозим"
    ws["P1"], ws["U1"], ws["AR1"] = "Ф.И.О", "Маълумоти", "Туғилган йили"

    for i, name in enumerate(NAMES):
        r = i + 2
        org, dep, pos = POS[i % len(POS)]
        ws[f"C{r}"], ws[f"D{r}"], ws[f"E{r}"] = org, dep, pos
        ws[f"P{r}"] = name
        ws[f"U{r}"] = EDUCATION[i % len(EDUCATION)]
        ws[f"AR{r}"] = f"{12 + (i % 17):02d}.0{1 + i % 9}.{1972 + i}"
    wb.save(os.path.join(out, "Baza yangi struktura.xlsx"))

    icon = Image.new("RGB", (24, 24), (200, 30, 30))

    # 0: .docx, logo first then the portrait -> min_photo_px must skip the logo
    make_docx(os.path.join(out, NAMES[0] + ".docx"),
              [("image1.png", png(icon)), ("image2.jpeg", jpeg(portrait(1)))],
              "Маълумотнома")
    # 1: .docx, portrait is the only image
    make_docx(os.path.join(out, NAMES[1] + ".docx"), [("image1.jpeg", jpeg(portrait(2)))], "Маълумотнома")
    # 2: standalone .jpg, name in Latin
    with open(os.path.join(out, NAMES[2] + ".jpg"), "wb") as fh:
        fh.write(jpeg(portrait(3)))
    # 3: old binary .doc
    make_fake_doc(os.path.join(out, NAMES[3] + ".doc"), jpeg(portrait(4)))
    # 4: .rtf
    make_rtf(os.path.join(out, NAMES[4] + ".rtf"), jpeg(portrait(5)))
    # 5: .png, and the file name is spelled slightly differently (fuzzy match)
    with open(os.path.join(out, "Rahimov Farrux Gayratovich.png"), "wb") as fh:
        fh.write(png(portrait(6)))
    # 6: .docx with no usable image at all
    make_docx(os.path.join(out, NAMES[6] + ".docx"), [("image1.png", png(icon))], "Расмсиз ҳужжат")
    # 7: no file at all -> placeholder

    print(f"[ok] Demo papka tayyor: {out}")
    print(f"     {len(NAMES)} kishi, {len(os.listdir(out)) - 1} ta fayl")


if __name__ == "__main__":
    main()
