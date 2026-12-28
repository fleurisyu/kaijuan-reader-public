"""Apply presentation changes only to the verified Pages build."""
from pathlib import Path
import shutil

HERE = Path(__file__).resolve().parent


def prepare(site):
    art = HERE / 'art'
    covers = [f'cover-{i}.webp' for i in range(5)]
    assert sum((art / name).stat().st_size for name in covers) < 2_000_000
    for name in covers + ['home.webp', 'paper.webp', 'shelf.webp', 'spines.webp']:
        shutil.copyfile(art / name, site / 'art' / name)

    def edit(name, replacements, extra=None):
        path = site / name
        text = path.read_text(encoding='utf-8')
        for old, new, expected in replacements:
            assert text.count(old) == expected, f'Review trial hooks in {name}: {old}'
            text = text.replace(old, new)
        if extra:
            text += '\n' + (HERE / extra).read_text(encoding='utf-8')
        path.write_text(text, encoding='utf-8')

    # Start with the current sample. Other covers can load while the intro plays.
    links = '\n    '.join(
        f'<link rel="preload" as="image" href="art/{name}" fetchpriority="{priority}">'
        for name, priority in [('home.webp', 'high'), (covers[0], 'high')]
        + [(name, 'low') for name in covers[1:]]
    )
    edit('index.html', [
        ('<link rel="stylesheet"', links + '\n    <link rel="stylesheet"', 1),
        ('<div id="palette"', '<span id="trialTip" role="status"></span>\n            <div id="palette"', 1),
    ])
    edit('style.css', [('.png)', '.webp)', 6)], 'trial.css')
    edit('flight.js', [('art/paper.png', 'art/paper.webp', 1)])
    edit('app.js', [
        ('.png)', '.webp)', 4),
        ('b.style.setProperty("--art",', 'b.dataset.cloth = index;\n  b.style.setProperty("--art",', 1),
        ('  $("left").focus({ preventScroll: true });\n  const lost =',
         '  offerTrialTip();\n  $("left").focus({ preventScroll: true });\n  const lost =', 1),
    ], 'trial.js')
    for name in ('app.js', 'style.css', 'flight.js'):
        assert '.png' not in (site / name).read_text(encoding='utf-8'), name
