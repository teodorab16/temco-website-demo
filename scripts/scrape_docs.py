"""Download every public product document and page, extract plain text.
Usage: python3 -I scrape_docs.py <kb-raw-dir>
Writes <kb-raw>/pdf/<sha>.json  {url, pages:[text,...]}
       <kb-raw>/html/<sha>.json {url, title, text}
"""
import json, os, sys, hashlib, subprocess, urllib.request, urllib.parse, re, time
from concurrent.futures import ThreadPoolExecutor
from bs4 import BeautifulSoup

RAW = sys.argv[1]
src = json.load(open(os.path.join(RAW, 'sources.json')))
os.makedirs(os.path.join(RAW, 'pdf'), exist_ok=True)
os.makedirs(os.path.join(RAW, 'html'), exist_ok=True)
UA = {'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
      'Accept-Language': 'ro-RO,ro;q=0.9,en;q=0.8'}
sha = lambda u: hashlib.sha1(u.encode()).hexdigest()[:16]
log = open(os.path.join(RAW, 'scrape.log'), 'a')

def fetch(url, timeout=90):
    q = urllib.parse.quote(url, safe=':/%?=&#+,;@')
    req = urllib.request.Request(q, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), r.headers.get('Content-Type', '')

def do_pdf(url):
    out = os.path.join(RAW, 'pdf', sha(url) + '.json')
    if os.path.exists(out): return 'cached'
    tmp = os.path.join(RAW, 'pdf', sha(url) + '.pdf')
    try:
        data, _ = fetch(url, 180)
        open(tmp, 'wb').write(data)
        txt = subprocess.run(['pdftotext', '-enc', 'UTF-8', tmp, '-'], capture_output=True, timeout=180).stdout.decode('utf-8', 'replace')
        pages = [re.sub(r'[ \t]+', ' ', p).strip() for p in txt.split('\f')]
        json.dump({'url': url, 'bytes': len(data), 'pages': pages}, open(out, 'w'), ensure_ascii=False)
        return 'ok %d pages %d chars' % (len(pages), sum(map(len, pages)))
    except Exception as e:
        return 'FAIL %s' % e
    finally:
        if os.path.exists(tmp): os.remove(tmp)

def main_text(html):
    s = BeautifulSoup(html, 'lxml')
    title = (s.title.get_text(strip=True) if s.title else '')
    for t in s(['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'aside', 'form', 'iframe']): t.decompose()
    for t in s.select('[class*="cookie"], [id*="cookie"], [class*="menu"], [class*="breadcrumb"], [class*="footer"], [class*="header"], [class*="newsletter"]'):
        t.decompose()
    root = s.find('main') or s.find('article') or s.body or s
    lines, seen = [], set()
    for el in root.find_all(['h1', 'h2', 'h3', 'h4', 'p', 'li', 'td', 'th', 'dt', 'dd']):
        if el.find(['p', 'li', 'td']): continue
        t = re.sub(r'\s+', ' ', el.get_text(' ', strip=True)).strip()
        if len(t) < 3 or t in seen: continue
        seen.add(t)
        lines.append(('## ' if el.name in ('h1', 'h2', 'h3') else '') + t)
    return title, '\n'.join(lines)

def do_html(url):
    out = os.path.join(RAW, 'html', sha(url) + '.json')
    if os.path.exists(out): return 'cached'
    try:
        data, ctype = fetch(url, 60)
        if 'pdf' in ctype.lower():
            return 'skip pdf'
        html = data.decode('utf-8', 'replace')
        title, text = main_text(html)
        json.dump({'url': url, 'title': title, 'text': text}, open(out, 'w'), ensure_ascii=False)
        return 'ok %d chars' % len(text)
    except Exception as e:
        return 'FAIL %s' % e

t0 = time.time()
with ThreadPoolExecutor(8) as ex:
    for url, res in zip(src['pdfs'], ex.map(do_pdf, list(src['pdfs']))):
        print('PDF', res, url, file=log, flush=True)
print('pdfs done in %ds' % (time.time() - t0), file=log, flush=True)
urls = list(src['shop']) + list(src['manu'])
with ThreadPoolExecutor(8) as ex:
    for url, res in zip(urls, ex.map(do_html, urls)):
        print('HTML', res, url, file=log, flush=True)
print('ALL DONE in %ds' % (time.time() - t0), file=log, flush=True)
