#!/usr/bin/env python3
"""
Builds the product assistant's knowledge base: data/kb.json

Usage: python3 -I scripts/build_kb.py <kb-raw-dir>
<kb-raw-dir> is the output of scripts/scrape_docs.py (sources.json, pdf/*.json, html/*.json).

Sources: TEMCO product pages (data/products.json), the official brochures /
datasheets (PDF, one passage per page), the TEMCO online shop pages and the
manufacturer pages linked from each product, TEMCO events.
"""
import json, os, re, sys, hashlib, html as H
from bs4 import BeautifulSoup

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = sys.argv[1]
J = lambda p: json.load(open(os.path.join(ROOT, 'data', p)))
products = J('products.json'); categories = J('categories.json'); tags = J('tags.json'); posts = J('posts.json')
src = json.load(open(os.path.join(RAW, 'sources.json')))
sha = lambda u: hashlib.sha1(u.encode()).hexdigest()[:16]

def undash(s):
    if not s: return s
    s = re.sub(r'(\d)\s*[–—]\s*(\d)', r'\1-\2', s)
    s = re.sub(r'\s+[–—]\s+', ' - ', s)
    return s.replace('–', '-').replace('—', '-')

def html_text(fragment):
    s = BeautifulSoup(fragment or '', 'lxml')
    for br in s.find_all('br'): br.replace_with('\n')
    for li in s.find_all('li'): li.insert(0, '• ')
    t = s.get_text('\n')
    t = re.sub(r'[ \t\xa0]+', ' ', t)
    t = re.sub(r'\n\s*\n+', '\n', t)
    return undash(t.strip())

def clean(t):
    t = H.unescape(t or '').replace('\xa0', ' ')
    t = re.sub(r'[ \t]+', ' ', t)
    t = re.sub(r'\n{2,}', '\n', t)
    return undash(t.strip())

# ---------------------------------------------------------------- categories
cat_by_id = {c['id']: c for c in categories}
def chain(cid):
    out = []
    while cid:
        c = cat_by_id[cid]; out.insert(0, c); cid = c['parent']
    return out
def subtree(cid):
    ids = {cid}
    for c in categories:
        if c['parent'] in ids: ids |= subtree(c['id'])
    return ids
cats_out = []
for c in categories:
    ids = subtree(c['id'])
    count = sum(1 for p in products if set(p['categories']) & ids)
    cats_out.append({'id': c['id'], 'name': undash(H.unescape(c['name'])), 'parent': c['parent'],
                     'count': count, 'url': '/categorie-produs/%s/' % c['path']})

# categories fixed in the site build for four uncategorised products
FIX = {'sistem-holter-ecg-holcard-24w-alfa-system-a712-v-301': [27], 'sistem-holter-ecg-holcard-24w-alfa-system-a703-v-301': [27],
       'silent-1c-umed-pompa-aspiratie-uscata-cu-canistra-producator-mgf-compressors': [34], 'microscop-inversat-de-cercetare-ix83-olympus': [61, 99]}
BRAND = {'Surgical Science – Simbionix': 'Surgical Science Simbionix'}
tag_name = {t['id']: H.unescape(t['name']) for t in tags}

# ---------------------------------------------------------------- products
P = []
idx = {}
for p in products:
    cats = p['categories'] or FIX.get(p['slug'], [])
    prim = p['primaryCategory'] or (cats[-1] if cats else None)
    path = ' > '.join(c['name'] for c in chain(prim)) if prim else ''
    docs = []
    unnamed = sum(1 for d in p['docs'] if not d['label'])
    k = 0
    for d in p['docs']:
        if d['label']: label = undash(d['label'])
        else:
            k += 1
            label = 'Broșură %s%s' % (p['model'] or p['name'], ' (%d)' % k if unnamed > 1 else '')
        docs.append({'label': label, 'url': d['url']})
    idx[p['slug']] = len(P)
    P.append({
        'slug': p['slug'], 'name': undash(p['name']), 'title': undash(p['title']), 'model': undash(p['model']),
        'manufacturer': undash(BRAND.get(p['manufacturer'], p['manufacturer'])), 'manufacturerUrl': p['manufacturerUrl'],
        'category': undash(H.unescape(path)), 'url': '/produse/%s/' % p['slug'], 'shopUrl': p['shopUrl'],
        'docs': docs, 'tags': [tag_name[t] for t in p['tags'] if t in tag_name],
        'description': html_text(p['description']) + ('\n' + '\n'.join(p['extra']) if p['extra'] else ''),
    })

# ---------------------------------------------------------------- chunks
chunks = []
def add(kind, title, url, text, prods, page=None, max_len=1700, overlap=200):
    text = clean(text)
    if len(text) < 60: return
    if len(text) <= max_len:
        chunks.append({'t': kind, 'title': title, 'url': url, 'page': page, 'p': prods, 'x': text}); return
    i = 0
    while i < len(text):
        piece = text[i:i + max_len]
        if i + max_len < len(text):  # cut at a sentence / line boundary
            cut = max(piece.rfind('\n'), piece.rfind('. '))
            if cut > max_len * 0.6: piece = piece[:cut + 1]
        chunks.append({'t': kind, 'title': title, 'url': url, 'page': page, 'p': prods, 'x': piece.strip()})
        if i + len(piece) >= len(text): break
        i += max(len(piece) - overlap, 1)

# 1) TEMCO product pages
for i, p in enumerate(P):
    head = '%s. Model: %s. Producător: %s. Categorie: %s.' % (p['title'], p['model'] or '-', p['manufacturer'] or '-', p['category'] or '-')
    docs = ('\nDocumente: ' + '; '.join(d['label'] for d in p['docs'])) if p['docs'] else ''
    shop = '\nDisponibil în magazinul online.' if p['shopUrl'] else ''
    add('temco', p['name'], p['url'], head + '\n' + p['description'] + docs + shop, [i])

# 2) Brochures / datasheets, one passage per page
pdf_pages = 0
for url, slugs in src['pdfs'].items():
    f = os.path.join(RAW, 'pdf', sha(url) + '.json')
    if not os.path.exists(f): continue
    doc = json.load(open(f))
    prods = sorted({idx[s] for s in slugs if s in idx})
    label = None
    for i in prods:
        for d in P[i]['docs']:
            if d['url'] == url: label = d['label']; break
        if label: break
    if 'company' in slugs: label = 'Broșura de prezentare TEMCO'
    if not label:
        label = 'Flyer eveniment' if any(s.startswith('post:') for s in slugs) else os.path.basename(url)
    names = ', '.join(P[i]['name'] for i in prods[:2])
    title = label + (' (%s)' % names if names and names not in label else '')
    for i, d in enumerate(P):
        for dd in d['docs']:
            if dd['url'] == url: dd['pages'] = len(doc['pages'])
    for n, page in enumerate(doc['pages'], 1):
        if len(page.strip()) >= 80:
            add('brochure', title, url, page, prods, page=n); pdf_pages += 1

# 3) Online shop and manufacturer pages
def html_doc(url):
    f = os.path.join(RAW, 'html', sha(url) + '.json')
    return json.load(open(f)) if os.path.exists(f) else None
BOILER = re.compile(r'(cookie|newsletter|coș|cos de cumparaturi|autentific|login|sign in|subscribe|privacy|toate drepturile|copyright|©)', re.I)
def strip_boiler(t):
    return '\n'.join(l for l in (t or '').split('\n') if not (len(l) < 90 and BOILER.search(l)))
for url, slug in src['shop'].items():
    d = html_doc(url)
    if d and d['text']:
        add('shop', 'Magazin online: ' + clean(d['title'] or P[idx[slug]]['name']), url, strip_boiler(d['text']), [idx[slug]] if slug in idx else [], max_len=1600)
for url, slugs in src['manu'].items():
    d = html_doc(url)
    if d and len(d['text']) > 200:
        prods = sorted({idx[s] for s in slugs if s in idx})
        add('maker', 'Site producător: ' + clean(d['title'] or url), url, strip_boiler(d['text'])[:12000], prods)

# 4) Events
for post in posts:
    add('event', undash(H.unescape(post['title'])), '/%s/' % post['slug'], html_text(post['body']), [])

company = """TEMCO (Tehno Electro Medical Company), Romanian distributor of medical equipment, founded in 1990 with three people; today more than 80 people, active across the country.
Certifications: ISO 9001:2015, ISO 13485:2016, ISO 14001:2015.
Head office: Str. Călușei nr. 69A, sector 2, București. Tel/fax 021/252 46 50, 021/252 46 67. office@temco.ro.
Other offices: Cluj-Napoca (Str. Republicii 65-67, tel 0264/599 331; P-ța 1 Mai 4-5; Str. Samuil Micu 1A), Alexandria, Iași, Constanța, București (Șos. Dudești-Pantelimon 42).
Firsts in Romania: 1992 the first functional abdominal laparoscopy kit (Cluj-Napoca, Clinica Chirurgie nr. 3, OLYMPUS equipment); 1996 the first Eco-Endoscope (OLYMPUS); FibroScan by Echosens (non-invasive liver fibrosis); MENTOR virtual-reality simulators by Simbionix.
Training and events registrations: cstupu@temco.ro, +40 744 552 454 (see /instruire-evenimente/).
Contact form: /contact/#formular. Dental products link to an online shop (echipamentestoma.ro)."""

kb = {'version': 1, 'company': company, 'categories': cats_out, 'products': P, 'chunks': chunks}
out = os.path.join(ROOT, 'data', 'kb.json')
json.dump(kb, open(out, 'w'), ensure_ascii=False, separators=(',', ':'))
from collections import Counter
print('products', len(P), '| chunks', len(chunks), Counter(c['t'] for c in chunks), '| pdf pages', pdf_pages,
      '| size %.1f MB' % (os.path.getsize(out) / 1048576))
