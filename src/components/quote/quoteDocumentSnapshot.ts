/** Export the actual customer document, not application chrome or internal cost panels. */
export async function quoteDocumentSnapshot(): Promise<string> {
  const source = document.querySelector<HTMLElement>('article.quote-doc');
  if (!source) throw new Error('报价单尚未加载，请稍后重试');
  const clone = source.cloneNode(true) as HTMLElement;
  for (const image of clone.querySelectorAll('img')) {
    const response = await fetch(image.src);
    if (!response.ok) throw new Error('品牌图片加载失败，请刷新后重试');
    const blob = await response.blob();
    image.src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result)); reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    image.removeAttribute('srcset');
  }
  const styles = Array.from(document.styleSheets).map(sheet => {
    try { return Array.from(sheet.cssRules).map(rule => rule.cssText).join('\n'); }
    catch { throw new Error('无法读取报价单样式，请刷新后重试'); }
  }).join('\n');
  const printStyles = `
@page { size:A4 portrait; margin:14mm 12mm; }
html,body { margin:0!important; padding:0!important; background:white!important; }
body { font-family:"Microsoft YaHei","Noto Sans CJK SC",Arial,sans-serif; }
.quote-doc { width:186mm!important; max-width:none!important; margin:0 auto!important; padding:0!important; box-shadow:none!important; overflow:visible!important; }
.quote-doc *, .quote-doc section { break-inside:auto!important; page-break-inside:auto!important; }
.quote-doc thead { display:table-header-group; }
.quote-doc tr,.quote-doc .quote-doc-keep,.quote-doc header { break-inside:avoid!important; page-break-inside:avoid!important; }
.quote-doc p,.quote-doc span,.quote-doc h3 { color:inherit; }
.quote-doc .quote-doc-accent { color:#a30c1c!important; }
.quote-doc .quote-seal { color:#c8102e!important; }
.quote-doc { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
@media screen { body { padding:24px 0!important; background:#e4e4e7!important; } .quote-doc { background:white; padding:14mm 12mm!important; width:210mm!important; box-shadow:0 2px 12px #0001!important; } }
`;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>客户报价单</title><style>'+styles+'</style><style>'+printStyles+'</style></head><body>'+clone.outerHTML+'</body></html>';
}

export async function printQuoteDocument(html: string): Promise<void> {
  const frame = document.createElement('iframe');
  frame.setAttribute('title','报价单打印');
  frame.style.cssText='position:fixed;width:1px;height:1px;left:-9999px;top:0;border:0';
  document.body.append(frame);
  await new Promise<void>((resolve, reject) => {
    frame.onload=()=>resolve(); frame.onerror=()=>reject(new Error('打印文档加载失败')); frame.srcdoc=html;
  });
  await frame.contentDocument?.fonts.ready;
  frame.contentWindow?.addEventListener('afterprint',()=>frame.remove(),{once:true});
  frame.contentWindow?.print();
}
