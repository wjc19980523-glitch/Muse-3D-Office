"""Extract selected plain text from small, non-macro Office files. No filesystem access to user documents."""
import io, sys, zipfile, re
from xml.etree import ElementTree as X

def check(value):
    if not value:
        raise ValueError()

def plain(source,kind):
    check(0<len(source)<=2*1024**2)
    with zipfile.ZipFile(io.BytesIO(source)) as doc:
        all_items=doc.infolist()
        names={entry.filename for entry in all_items}
        check(len(names)==len(all_items)<=220 and sum(e.file_size for e in all_items)<=8*1024**2)
        check(all(e.file_size<=3*1024**2 and e.compress_type in (0,8) and not e.flag_bits & 1 and
                  not re.search(r'vbaProject|macrosheets|externalLinks|embeddings|encryptedPackage',e.filename,re.I) for e in all_items))
        def xml(key):
            raw=doc.read(key).decode('utf-8-sig')
            check(not re.search(r'<!DOCTYPE|<!ENTITY|\x00',raw,re.I))
            tree=X.fromstring(raw)
            check(sum(1 for _ in tree.iter())<80000)
            return tree
        if kind=='docx':
            w='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
            text=xml('word/document.xml')
            check(text.tag==w+'document')
            check(all(n.tag not in {w+'instrText',w+'fldSimple',w+'vanish',w+'del',w+'altChunk'} for n in text.iter()))
            return '\n'.join(''.join(n.text or '' for n in p.iter(w+'t')) for p in text.iter(w+'p'))
        check(kind=='xlsx')
        x='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
        sheets=list(xml('xl/workbook.xml').iter(x+'sheet'))
        check(len(sheets)==1 and sheets[0].get('state','visible')=='visible')
        parts=[k for k in names if re.fullmatch(r'xl/worksheets/sheet\d+\.xml',k)]
        check(len(parts)==1)
        table=xml(parts[0])
        check(table.tag==x+'worksheet' and not any(n.tag==x+'f' or n.get('hidden','0') not in ('0','false') for n in table.iter()))
        strings=[]
        if 'xl/sharedStrings.xml' in names:
            strings=[''.join(n.text or '' for n in item.iter(x+'t')) for item in xml('xl/sharedStrings.xml').iter(x+'si')]
        rows=[]
        cells=0
        for row in table.iter(x+'row'):
            out=[]
            for cell in row.findall(x+'c'):
                ref=cell.get('r','')
                check(re.fullmatch(r'[A-Z]{1,3}[1-9]\d{0,6}',ref))
                t=cell.get('t','n')
                value=cell.findtext(x+'v','')
                if t=='s':
                    check(value.isdecimal())
                    value=strings[int(value)]
                elif t=='inlineStr':
                    value=''.join(n.text or '' for n in cell.iter(x+'t'))
                else:
                    check(t in ('n','b','str','d'))
                cells+=len(value)+len(ref)+2
                check(cells<=32768)
                out.append(ref+'='+value)
            rows.append('\t'.join(out))
        return '\n'.join(rows)
try:
    body=plain(sys.stdin.buffer.read(2097153),sys.argv[1])
    check(0<len(body.encode('utf8'))<=32768)
    sys.stdout.buffer.write(body.encode('utf-8'))
except Exception:
    sys.exit(2)
