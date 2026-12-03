import os, re
p = os.path.join(os.path.dirname(__file__), 'kan_page.html')
s = open(p, encoding='utf8').read()


def R(a, b):
    global s
    assert a in s, a[:80]
    s = s.replace(a, b)


# fonts
s = re.sub(r'@font-face\{font-family:"Archivo Black".*?\}\n',
           '@font-face{font-family:"Cinzel";font-style:normal;font-weight:400 900;font-display:swap;src:url(data:font/woff2;base64,__CINZEL__) format("woff2")}\n', s, count=1)
s = re.sub(r'--sheet:url\("[^"]*"\);', '--sheet:url("__SHEET__");', s, count=1)
R('.disp{font-family:"Archivo Black",Impact,sans-serif;font-weight:400;text-transform:uppercase;letter-spacing:-.01em;line-height:.92}',
  '.disp{font-family:Cinzel,"Times New Roman",serif;font-weight:700;text-transform:uppercase;letter-spacing:.02em;line-height:.95}')

# head
R('<title>Stride: Plant Protein Bars</title>', '<title>KAN Mountain Arabica</title>')
R('content="Five bold flavours of plant protein bar. Pressed, not baked."',
  'content="KAN, Kaho Arabica Northern: three roasts of 100% Arabica coffee from the highlands of Northern Thailand."')

# intro
R('#intro{position:fixed;inset:0;z-index:100;background:#ab9ac4;transition:opacity .35s ease}',
  '#intro{position:fixed;inset:0;z-index:100;background:#141414;transition:opacity .6s ease}')
R('#intro.logo{background:var(--cream)}', '')
R('.stamp svg{width:calc(120*var(--u));height:calc(120*var(--u))}\n.stamp b{font:800 calc(72*var(--u))/1 Inter,sans-serif;letter-spacing:.06em}',
  '.stamp i{display:block;width:max(260px,calc(480*var(--u)));aspect-ratio:667/384}')
s = re.sub(r'  <video id="introVid".*?</video>\n', '', s, count=1, flags=re.S)
s = re.sub(r'  <div class="stamp" aria-hidden="true">.*?</div>\n',
           '  <div class="stamp" role="img" aria-label="KAN, Kaho Arabica Northern"><i class="spr"></i></div>\n', s, count=1, flags=re.S)

# nav brand
s = re.sub(r'<svg class="mark".*?</svg>\n    <b>STRIDE</b>', '<span class="mark-m" aria-hidden="true"></span>\n    <b>KAN</b>', s, count=1, flags=re.S)
R('aria-label="Stride home"', 'aria-label="KAN home"')
R('.mark{width:calc(36*var(--n));height:calc(36*var(--n));flex:none}\n.mark .d{fill:var(--ink)}.mark .m{fill:var(--cream)}\n#nav.dark .mark .d{fill:var(--cream)}#nav.dark .mark .m{fill:var(--ink)}',
  '.mark-m{display:block;flex:none;width:max(54px,calc(74*var(--n)));aspect-ratio:572/154;background:currentColor;-webkit-mask-image:var(--sheet);mask-image:var(--sheet);-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat}\n.brand b{font-family:Cinzel,serif;font-weight:700;letter-spacing:.24em}')
R('.brand{display:flex;align-items:center;gap:calc(11*var(--n));font:800 calc(15.5*var(--n))/1 Inter,sans-serif;letter-spacing:.06em}',
  '.brand{display:flex;align-items:center;gap:calc(12*var(--n));font:700 max(15px,calc(19*var(--n)))/1 Cinzel,serif}')
R('.brand{gap:9px;font-size:15px}.mark{width:32px;height:32px}', '.brand{gap:9px;font-size:16px}')
R('<a href="#flavors" data-s="0">Flavors</a><a href="#inside" data-s="1">Inside</a><a href="#shop" data-s="2">Shop</a><a href="#range" data-s="3">Range</a>',
  '<a href="#flavors" data-s="0">Roasts</a><a href="#inside" data-s="1">Origin</a><a href="#shop" data-s="2">Shop</a><a href="#range" data-s="3">Bundle</a>')
R('<a class="dibs" href="#range">First dibs</a>', '<a class="dibs" href="#shop">Shop now</a>')
R('aria-label="Flavours"', 'aria-label="Roasts"')
R('aria-label="Next flavour"', 'aria-label="Next roast"')

# outline numbers lighter
R('#count{position:absolute;', '#count{font-weight:400;position:absolute;')
R('.in-num{position:absolute;left:510px;top:240px;width:640px;text-align:center;font-size:428px;',
  '.in-num{font-weight:400;position:absolute;left:400px;top:240px;width:640px;text-align:center;font-size:400px;')
R('#inBar{position:absolute;left:665px;top:110px;width:330px;height:694px}', '#inBar{position:absolute;left:440px;top:210px;width:560px;height:517px}')
R('.in-head{position:absolute;left:40px;top:300px;margin:0;font-size:88px;', '.in-head{position:absolute;left:40px;top:300px;margin:0;font-size:80px;')
R('#inBar{left:115px;top:200px;width:160px;height:336px}', '#inBar{left:35px;top:236px;width:320px;height:296px}')
R('.in-head{left:16px;top:84px;font-size:40px}', '.in-head{left:16px;top:84px;font-size:38px}')
R('.in-num{left:0;width:390px;top:250px;font-size:210px}', '.in-num{left:0;width:390px;top:270px;font-size:190px}')

# shop
R('.cards{display:grid;grid-template-columns:repeat(5,1fr);', '.cards{display:grid;grid-template-columns:repeat(3,1fr);')
R('.card{position:relative;height:calc(390*var(--w));', '.card{position:relative;height:calc(440*var(--w));')
R('.card .nm{position:absolute;left:0;right:0;top:calc(26*var(--w));text-align:center;font-size:calc(30.5*var(--w));',
  '.card .nm{position:absolute;left:0;right:0;top:calc(30*var(--w));text-align:center;font-size:calc(34*var(--w));')
R('.pk{position:absolute;left:50%;top:calc(104*var(--w));width:calc(121*var(--w));height:calc(255*var(--w));margin-left:calc(-60.5*var(--w));',
  '.pk{position:absolute;left:50%;top:calc(116*var(--w));width:calc(320*var(--w));height:calc(296*var(--w));margin-left:calc(-160*var(--w));')
R('.card{flex:0 0 68vw;max-width:300px;height:min(108vw,440px);', '.card{flex:0 0 74vw;max-width:320px;height:min(96vw,420px);')
R('.pk{top:28%;height:60%;width:auto;aspect-ratio:411/857;left:50%;margin-left:0;translate:-50% 0}',
  '.pk{top:27%;width:84%;height:auto;aspect-ratio:640/591;left:50%;margin-left:0;translate:-50% 0}')
R('Five bold flavours. Same<br> real ingredients. Pick your<br> favourite (or try them all).',
  'Three roasts. Same<br> mountain beans. Pick your<br> favourite (or try them all).')

# builder
R('<span class="line"><span>save $1.49</span></span>', '<span class="line"><span>save ฿120</span></span>')
R('<span class="pr">$7.48</span>', '<span class="pr">฿1,050</span>')
R('.slot{position:absolute;width:calc(170*var(--w));height:calc(240*var(--w));', '.slot{position:absolute;width:calc(190*var(--w));height:calc(180*var(--w));')
R('.slot .sb{width:calc(92*var(--w));height:calc(194*var(--w));', '.slot .sb{width:calc(150*var(--w));height:calc(139*var(--w));')
R('.slot.full .x{transform:translateY(calc(-108*var(--w))) scale(.85)}', '.slot.full .x{transform:translateY(calc(-92*var(--w))) scale(.85)}')
R('.th{width:calc(107*var(--w));', '.th{width:calc(160*var(--w));')
R('.th .sq{width:calc(107*var(--w));height:calc(107*var(--w));', '.th .sq{width:calc(160*var(--w));height:calc(160*var(--w));')
R('.th .sq i{display:block;width:calc(36*var(--w));height:calc(76*var(--w))}', '.th .sq i{display:block;width:calc(112*var(--w));height:calc(103*var(--w))}')
R('.th .lb{font:800 calc(11*var(--w))/1.1 Inter', '.th .lb{font:800 max(10px,calc(12*var(--w)))/1.1 Inter')
R('width:calc(631*var(--w));height:calc(54*var(--w));', 'width:calc(528*var(--w));height:calc(54*var(--w));')
R('.slot{width:90px;height:130px}\n  .slot .sb{width:52px;height:110px}', '.slot{width:104px;height:100px}\n  .slot .sb{width:96px;height:89px}')
R('.slot.full .x{transform:translateY(-64px) scale(.85)}', '.slot.full .x{transform:translateY(-58px) scale(.85)}')
R('.thumbs{gap:2%;margin-top:10px}\n  .th{width:18.4%;gap:7px}', '.thumbs{gap:2.75%;margin-top:10px}\n  .th{width:31.5%;gap:7px}')
R('.th .sq i{width:30%;height:auto;aspect-ratio:411/857}', '.th .sq i{width:72%;height:auto;aspect-ratio:640/591}')
R('.th .lb{font-size:9.5px}', '.th .lb{font-size:11px}')

open(p, 'w', encoding='utf8').write(s)
print('ok')
