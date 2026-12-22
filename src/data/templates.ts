import type { SiteTemplate } from '../types';

export const HERO_IMAGE = '/src/assets/images/hero_nordvard_studio_1797932243809.jpg';
export const PORTFOLIO_IMAGE = '/src/assets/images/template_portfolio_1797932244817.jpg';
export const CAFE_IMAGE = '/src/assets/images/template_cafe_1797932243418.jpg';
export const AGENCY_IMAGE = '/src/assets/images/template_agency_1797932244907.jpg';

export const SITE_TEMPLATES: SiteTemplate[] = [
  {
    id: 'nordisk-form',
    title: 'Arkitekt & Formgivare',
    slugSuggestion: 'nordisk-form',
    category: 'Portfölj',
    description: 'Avskalad portföljsida med fokus på material, utvalda projekt och kontaktuppgifter.',
    thumbnailUrl: PORTFOLIO_IMAGE,
    html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nordisk Form — Arkitektur & Inredning</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FAFAF9; color: #1C1917; line-height: 1.65; }
    .wrap { max-width: 1080px; margin: 0 auto; padding: 0 28px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 28px 0; border-bottom: 1px solid #E7E5E4; }
    .brand { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 18px; letter-spacing: -0.02em; text-decoration: none; color: #1C1917; }
    nav a { margin-left: 28px; text-decoration: none; color: #57534E; font-size: 14px; font-weight: 500; }
    nav a:hover { color: #1C1917; }
    .hero { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 48px; align-items: center; padding: 72px 0; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(34px, 4.5vw, 54px); line-height: 1.08; letter-spacing: -0.03em; margin-bottom: 20px; }
    .lead { font-size: 17px; color: #57534E; max-width: 460px; margin-bottom: 32px; }
    .btn { display: inline-block; background: #1C1917; color: #FAFAF9; padding: 13px 26px; text-decoration: none; font-size: 14px; font-weight: 500; border-radius: 6px; }
    .hero img { width: 100%; aspect-ratio: 4/3; object-fit: cover; border-radius: 8px; }
    .projects { padding: 64px 0; border-top: 1px solid #E7E5E4; }
    .projects h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 26px; letter-spacing: -0.02em; margin-bottom: 36px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 28px; }
    .item { border-top: 1px solid #D6D3D1; padding-top: 18px; }
    .meta { font-size: 12px; color: #78716C; margin-bottom: 8px; }
    .item h3 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 18px; margin-bottom: 8px; }
    .item p { font-size: 14px; color: #57534E; }
    footer { padding: 48px 0; border-top: 1px solid #E7E5E4; display: flex; justify-content: space-between; font-size: 14px; color: #78716C; }
    @media (max-width: 760px) { .hero, .grid { grid-template-columns: 1fr; } header { flex-direction: column; gap: 16px; } nav a { margin: 0 12px; } footer { flex-direction: column; gap: 10px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="brand" href="#">Nordisk Form</a>
      <nav>
        <a href="#projekt">Projekt</a>
        <a href="#arbetssatt">Arbetssätt</a>
        <a href="#kontakt">Kontakt</a>
      </nav>
    </header>
    <section class="hero">
      <div>
        <h1>Tidlös arkitektur formad av ljus och natursten.</h1>
        <p class="lead">Vi ritar bostäder, ateljéer och publika rum med fokus på kalksten, obehandlad ek och stillhet som håller i generationer.</p>
        <a class="btn" href="#kontakt">Boka ett samtal</a>
      </div>
      <img src="${PORTFOLIO_IMAGE}" alt="Arkitektbord med kalkstensprover och skisser" />
    </section>
    <section class="projects" id="projekt">
      <h2>Utvalda uppdrag</h2>
      <div class="grid">
        <div class="item">
          <div class="meta">Gotland · 2026</div>
          <h3>Villa Östervik</h3>
          <p>Enplanshus i lokal kalksten med genomsikt mot Östersjön och platsbyggd furuinredning.</p>
        </div>
        <div class="item">
          <div class="meta">Stockholm · 2025</div>
          <h3>Galleri Nybro</h3>
          <p>Varsam ombyggnad av en sekelskifteslokal till utställningsrum med filtrerat dagsljus.</p>
        </div>
        <div class="item">
          <div class="meta">Göteborg · 2025</div>
          <h3>Ateljé Klippan</h3>
          <p>Kompakt arbetsstudio för keramik och textil där akustikputs och ask möter havsljuset.</p>
        </div>
      </div>
    </section>
    <footer id="kontakt">
      <span>Nordisk Form AB · Skeppsbron 18, Stockholm</span>
      <span>hej@nordiskform.se</span>
    </footer>
  </div>
</body>
</html>`,
  },
  {
    id: 'kaffe-haga',
    title: 'Kafferosteri & Kafé',
    slugSuggestion: 'kaffe-haga',
    category: 'Restaurang',
    description: 'Varm och inbjudande kafésida med meny, öppettider och adress i Göteborg.',
    thumbnailUrl: CAFE_IMAGE,
    html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kaffe Haga — Rosteri & Kaffebar</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FDFCFB; color: #1F2421; line-height: 1.65; }
    .wrap { max-width: 1040px; margin: 0 auto; padding: 0 28px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 26px 0; border-bottom: 1px solid #EAE7E1; }
    .logo { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 19px; color: #1F2421; text-decoration: none; }
    nav a { margin-left: 24px; text-decoration: none; color: #5C605D; font-size: 14px; font-weight: 500; }
    .hero { padding: 56px 0 48px; }
    .hero img { width: 100%; max-height: 460px; object-fit: cover; border-radius: 10px; margin-bottom: 36px; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(32px, 4vw, 48px); letter-spacing: -0.025em; line-height: 1.1; margin-bottom: 14px; max-width: 680px; }
    .sub { font-size: 17px; color: #5C605D; max-width: 560px; }
    .menu { padding: 52px 0; border-top: 1px solid #EAE7E1; display: grid; grid-template-columns: 1fr 1fr; gap: 56px; }
    h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 22px; margin-bottom: 24px; letter-spacing: -0.015em; }
    .row { display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid #F0EDE8; font-size: 15px; }
    .price { font-variant-numeric: tabular-nums; color: #4A4D4B; font-weight: 500; }
    .desc { font-size: 13px; color: #757875; display: block; margin-top: 2px; }
    .visit { background: #F5F3EF; padding: 36px; border-radius: 10px; margin: 24px 0 64px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 24px; }
    .visit strong { display: block; font-family: 'Plus Jakarta Sans', sans-serif; margin-bottom: 4px; }
    @media (max-width: 720px) { .menu { grid-template-columns: 1fr; gap: 36px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="logo" href="#">Kaffe Haga</a>
      <nav>
        <a href="#meny">Meny</a>
        <a href="#besok">Hitta hit</a>
      </nav>
    </header>
    <section class="hero">
      <img src="${CAFE_IMAGE}" alt="Handbryggt kaffe på ljus askbänk i Haga" />
      <h1>Ljusrostat specialkaffe och nybakad kardemummabulle varje morgon.</h1>
      <p class="sub">Sedan 2019 rostar vi små partier från kooperativ i Etiopien, Kenya och Colombia — serverade i handdrejad keramik mitt i Haga.</p>
    </section>
    <section class="menu" id="meny">
      <div>
        <h2>Brygg & Espresso</h2>
        <div class="row"><div>Handbryggd V60<span class="desc">Veckans enskilda gårdslott</span></div><span class="price">54 kr</span></div>
        <div class="row"><div>Cortado<span class="desc">Dubbel espresso med ekologisk mjölk</span></div><span class="price">46 kr</span></div>
        <div class="row"><div>Cappuccino<span class="desc">Serveras med havre eller komjölk</span></div><span class="price">49 kr</span></div>
        <div class="row"><div>Cold Brew<span class="desc">Kallbryggt i 18 timmar med apelsinskal</span></div><span class="price">56 kr</span></div>
      </div>
      <div>
        <h2>Från bageriet</h2>
        <div class="row"><div>Kardemummabulle<span class="desc">Surdeg, nymortlad grön kardemumma</span></div><span class="price">42 kr</span></div>
        <div class="row"><div>Surdegsfralla med lagrad ost<span class="desc">Västerbottensost och smörgåskrasse</span></div><span class="price">68 kr</span></div>
        <div class="row"><div>Mandelcroissant<span class="desc">Bakad på svenskt kultursmör</span></div><span class="price">48 kr</span></div>
        <div class="row"><div>Säsongspaj<span class="desc">Rabarber eller blåbär efter årstid</span></div><span class="price">58 kr</span></div>
      </div>
    </section>
    <section class="visit" id="besok">
      <div><strong>Adress</strong>Haga Nygata 14, 413 01 Göteborg</div>
      <div><strong>Vardagar</strong>07:30 – 17:30</div>
      <div><strong>Helger</strong>09:00 – 16:30</div>
    </section>
  </div>
</body>
</html>`,
  },
  {
    id: 'studio-solvik',
    title: 'Design- & Filmstudio',
    slugSuggestion: 'studio-solvik',
    category: 'Företag',
    description: 'Modern företagssida för byråer och konsulter med tydliga tjänster och kundcase.',
    thumbnailUrl: AGENCY_IMAGE,
    html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Studio Solvik — Varumärke & Rörligt</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FFFFFF; color: #0F172A; line-height: 1.6; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 0 32px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 26px 0; border-bottom: 1px solid #E2E8F0; }
    .brand { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 18px; letter-spacing: -0.02em; color: #0F172A; text-decoration: none; }
    nav a { margin-left: 28px; color: #475569; text-decoration: none; font-size: 14px; font-weight: 500; }
    .hero { padding: 72px 0 56px; display: grid; grid-template-columns: 1fr 1fr; gap: 48px; align-items: center; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(34px, 4.2vw, 52px); line-height: 1.08; letter-spacing: -0.03em; margin-bottom: 20px; }
    .lead { font-size: 17px; color: #475569; margin-bottom: 30px; }
    .cta { display: inline-block; background: #1D4ED8; color: #FFFFFF; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 500; font-size: 14px; }
    .hero img { width: 100%; aspect-ratio: 4/3; object-fit: cover; border-radius: 8px; }
    .services { padding: 64px 0; border-top: 1px solid #E2E8F0; }
    .services h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 28px; margin-bottom: 36px; letter-spacing: -0.02em; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; }
    .card { padding-top: 20px; border-top: 1px solid #CBD5E1; }
    .num { font-size: 13px; color: #1D4ED8; font-weight: 600; margin-bottom: 10px; }
    .card h3 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 19px; margin-bottom: 10px; }
    .card p { font-size: 15px; color: #475569; }
    footer { padding: 44px 0; border-top: 1px solid #E2E8F0; display: flex; justify-content: space-between; font-size: 14px; color: #64748B; }
    @media (max-width: 760px) { .hero, .grid { grid-template-columns: 1fr; } footer { flex-direction: column; gap: 8px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="brand" href="#">Studio Solvik</a>
      <nav>
        <a href="#tjanster">Tjänster</a>
        <a href="#kontakt">Kontakt</a>
      </nav>
    </header>
    <section class="hero">
      <div>
        <h1>Digitala produkter och film som gör komplicerat enkelt.</h1>
        <p class="lead">Vi hjälper nordiska teknikbolag och industriföretag att bygga tydliga webbsidor, identiteter och lanseringsfilmer utan onödigt brus.</p>
        <a class="cta" href="#kontakt">Kontakta studion</a>
      </div>
      <img src="${AGENCY_IMAGE}" alt="Ljus skandinavisk studio med ekbänk och betonggolv" />
    </section>
    <section class="services" id="tjanster">
      <h2>Vad vi levererar</h2>
      <div class="grid">
        <div class="card">
          <div class="num">01</div>
          <h3>Webb & Produktdesign</h3>
          <p>Från första skiss och prototyp till snabba, tillgängliga webbsidor som fungerar på alla skärmar.</p>
        </div>
        <div class="card">
          <div class="num">02</div>
          <h3>Visuell identitet</h3>
          <p>Typografi, färgpaletter och riktlinjer som ger ert företag ett eget och igenkännbart uttryck.</p>
        </div>
        <div class="card">
          <div class="num">03</div>
          <h3>Kortfilm & Motion</h3>
          <p>Skarpa produktvideos och animerade presentationer redo för både webbplats och sociala kanaler.</p>
        </div>
      </div>
    </section>
    <footer id="kontakt">
      <span>Studio Solvik AB · Malmö</span>
      <span>info@studiosolvik.se</span>
    </footer>
  </div>
</body>
</html>`,
  },
  {
    id: 'produkt-lansering',
    title: 'Produktlansering',
    slugSuggestion: 'lyx-horlur-lansering',
    category: 'Produkt',
    description: 'Ren lanseringssida med tydligt värdeerbjudande, specifikationer och förhandsbokning.',
    thumbnailUrl: HERO_IMAGE,
    html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fjäll 01 — Tyst arbetsyta</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #0F172A; color: #F8FAFC; line-height: 1.6; }
    .wrap { max-width: 1080px; margin: 0 auto; padding: 0 28px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 26px 0; border-bottom: 1px solid #1E293B; }
    .brand { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 18px; color: #F8FAFC; text-decoration: none; }
    nav a { margin-left: 24px; color: #94A3B8; text-decoration: none; font-size: 14px; }
    .hero { padding: 72px 0 48px; text-align: center; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(36px, 5vw, 58px); letter-spacing: -0.03em; line-height: 1.06; margin: 0 auto 20px; max-width: 760px; }
    .lead { font-size: 18px; color: #CBD5E1; max-width: 580px; margin: 0 auto 32px; }
    .btn { display: inline-block; background: #2563EB; color: #FFFFFF; padding: 13px 28px; border-radius: 6px; text-decoration: none; font-weight: 500; font-size: 15px; }
    .hero img { width: 100%; margin-top: 48px; border-radius: 10px; border: 1px solid #1E293B; aspect-ratio: 16/9; object-fit: cover; }
    .specs { padding: 64px 0; display: grid; grid-template-columns: repeat(3, 1fr); gap: 28px; border-top: 1px solid #1E293B; margin-top: 32px; }
    .spec-num { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 32px; font-weight: 700; margin-bottom: 6px; font-variant-numeric: tabular-nums; }
    .spec-label { color: #94A3B8; font-size: 14px; }
    footer { padding: 36px 0; border-top: 1px solid #1E293B; text-align: center; font-size: 13px; color: #64748B; }
    @media (max-width: 680px) { .specs { grid-template-columns: 1fr; text-align: center; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="brand" href="#">Fjäll 01</a>
      <nav>
        <a href="#fakta">Specifikationer</a>
        <a href="#boka">Förhandsboka</a>
      </nav>
    </header>
    <section class="hero">
      <h1>Byggd för ostört arbete i nordiskt dagsljus.</h1>
      <p class="lead">Skrivbordet i massiv svensk ek med dold kabelkanal och matt yta som dämpar bländning hela arbetsdagen.</p>
      <a class="btn" id="boka" href="mailto:order@fjall01.se">Bevaka lansering</a>
      <img src="${HERO_IMAGE}" alt="Fjäll 01 arbetsbord i dagsljus" />
    </section>
    <section class="specs" id="fakta">
      <div><div class="spec-num">160 × 80 cm</div><div class="spec-label">Arbetsyta i massiv ek</div></div>
      <div><div class="spec-num">100 %</div><div class="spec-label">FSC-certifierat nordiskt trä</div></div>
      <div><div class="spec-num">10 år</div><div class="spec-label">Strukturell garanti</div></div>
    </section>
    <footer>Fjäll 01 · Designad i Stockholm, snickrad i Småland</footer>
  </div>
</body>
</html>`,
  },
];
