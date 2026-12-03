import os
p = os.path.join(os.path.dirname(__file__), 'kan_app.js')
s = open(p, encoding='utf8').read()


def R(a, b):
    global s
    assert a in s, a[:70]
    s = s.replace(a, b)


R("""let playing = false, logoShown = false;
const T = [];
function startPlay() {
  if (playing || logoShown || entered) return;
  try { vid.currentTime = .55; } catch (_) {}
  const p = vid.play();
  if (p && p.then) p.then(() => { playing = true; }).catch(() => showLogo()); else playing = true;
}
function showLogo() {
  if (logoShown || entered) return;
  logoShown = true; vid.pause();
  intro.classList.add('logo');
  T.push(setTimeout(enterHero, 380 + 650));
}""", """/* Logo intro: the KAN mark pops in on black, holds, then the hero enters. */
let logoShown = false;
const T = [];
spr($('.stamp i'), LOGO);
$$('.mark-m').forEach(el => sprMask(el, MARK));
function showLogo() {
  if (logoShown || entered) return;
  logoShown = true;
  intro.classList.add('logo');
  T.push(setTimeout(enterHero, 900 + 1100));
}""")
R("""  try { vid.pause(); } catch (_) {}
  intro.classList.add('out'); setTimeout(() => { intro.style.display = 'none'; vid.removeAttribute('src'); vid.load(); }, RM ? 0 : 400);""",
  """  intro.classList.add('out'); setTimeout(() => { intro.style.display = 'none'; }, RM ? 0 : 600);""")
R("""  if (vid.readyState >= 3) startPlay(); else vid.addEventListener('canplay', startPlay, { once: true });
  vid.addEventListener('ended', showLogo); vid.addEventListener('error', showLogo);
  T.push(setTimeout(() => { if (!playing) showLogo(); }, 3500));
  T.push(setTimeout(enterHero, 9000));""", """  T.push(setTimeout(showLogo, 250));
  T.push(setTimeout(enterHero, 6000));""")
R("""  if (!entered && playing && !logoShown && vid.currentTime >= 4.6) showLogo();
""", "")
R("const capHTML = n => STEPS[n].c.map(l => `<span>${l}</span>`).join('');",
  "const capHTML = n => (n < 3 ? STEPS[n].c : FL[curFl].notes.split(' • ')).map(l => `<span>${l}</span>`).join('');")
R("""  if (step === 3) xfade(headEl, () => { headEl.innerHTML = headHTML(3); }, 240, 40, 460);""", """  if (step === 3) {
    xfade(headEl, () => { headEl.innerHTML = headHTML(3); }, 240, 40, 460);
    xfade(capEl, () => { capEl.innerHTML = capHTML(3); }, 240, 40, 460);
  }""")
open(p, 'w', encoding='utf8').write(s)
print('patched')
