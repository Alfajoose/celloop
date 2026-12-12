import { describe, expect, it } from 'vitest';
import { pdfToSVG } from '../src/pdf';

const enc = (s: string) => new TextEncoder().encode(s);

/** A minimal PDF built by hand: objects in order, an xref is not needed by the reader. */
function makePdf(content: string, extra = '', resources = '<< >>'): Uint8Array {
  return enc(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
      `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources ${resources} >> endobj\n` +
      `4 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n${extra}%%EOF`,
  );
}

describe('PDF / Illustrator import', () => {
  it('turns paths and colours into SVG, flipped to y-down', async () => {
    const { svg } = await pdfToSVG(makePdf('1 0 0 rg 10 10 50 20 re f 0 0 1 RG 4 w 100 10 m 150 90 l S'));
    expect(svg).toContain('viewBox="0 0 200 100"');
    expect(svg).toContain('fill="#ff0000"');
    expect(svg).toContain('stroke="#0000ff"');
    expect(svg).toContain('stroke-width="4"');
    expect(svg).toContain('matrix(1 0 0 -1 0 100)');
  });

  it('applies cm, q/Q and clipping', async () => {
    const { svg } = await pdfToSVG(makePdf('q 2 0 0 2 10 0 cm 0 0 10 10 re W n 0 g 0 0 20 20 re f Q 0.5 g 0 0 5 5 re f'));
    expect(svg).toMatch(/<clipPath id="c\d+"[^>]*><path d="M10 0 L30 0 L30 20 L10 20 Z/);
    // The second rect is outside the q/Q, so it is not clipped.
    expect(svg).toMatch(/<\/g><path d="M0 0 L5 0 L5 5 L0 5 Z" fill="#808080"\/>/);
  });

  it('reads spot colours through PostScript tint functions', async () => {
    const fnStream = '{ dup 0 mul exch dup .6 mul exch dup 1 mul exch 0 mul }';
    const res = '<< /ColorSpace << /Spot [/Separation /Orange /DeviceCMYK 5 0 R] >> >>';
    const extra = `5 0 obj << /FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1 0 1] /Length ${fnStream.length} >>\nstream\n${fnStream}\nendstream\nendobj\n`;
    const { svg, notes } = await pdfToSVG(makePdf('/Spot cs 1 scn 0 0 10 10 re f', extra, res));
    expect(notes).toEqual([]);
    expect(svg).toMatch(/fill="#f[0-9a-f]{5}"/); // orange through the CMYK profile
  });

  it('reads text as editable text, with fonts, ToUnicode and kerning gaps', async () => {
    const cmap = 'begincmap 1 beginbfchar <0001> <0041> endbfchar 1 beginbfrange <0002> <0003> <00E9> endbfrange endcmap';
    const extra =
      '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding << /Differences [65 /quotedblleft /eacute] >> >> endobj\n' +
      '6 0 obj << /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+MyriadPro-It /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 8 0 R >> endobj\n' +
      '7 0 obj << /Type /Font /Subtype /CIDFontType0 /DW 500 >> endobj\n' +
      `8 0 obj << /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n`;
    const content = 'BT /F1 20 Tf 1 0 0 1 10 50 Tm [(Hi) -400 (AB)] TJ (!) Tj ET 1 0 0 rg BT /F2 6 Tf 2 0 0 2 10 20 Tm <000100020003> Tj ET BT 3 Tr /F1 9 Tf (hidden) Tj ET';
    const { svg, notes } = await pdfToSVG(makePdf(content, extra, '<< /Font << /F1 5 0 R /F2 6 0 R >> >>'));
    expect(notes).toEqual([]);
    // One run per line: the TJ gap becomes a space, the next Tj runs on.
    expect(svg).toContain('font-size="20" font-family="Arial" fill="#000000" font-weight="bold" xml:space="preserve">Hi “é!</text>');
    expect(svg).toContain('matrix(1 0 0 -1 10 50)');
    // A scaled text matrix becomes the font size.
    expect(svg).toContain('font-size="12" font-family="Myriad Pro" fill="#ff0000" font-style="italic" xml:space="preserve">Aéê</text>');
    expect(svg).not.toContain('hidden');
  });

  it('keeps Illustrator layers apart, hidden ones too', async () => {
    const extra = '10 0 obj << /Type /OCG /Name (Back) >> endobj\n11 0 obj << /Type /OCG /Name (Guides) >> endobj\n9 0 obj << /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [10 0 R 11 0 R] /D << /OFF [11 0 R] >> >> >> endobj\n';
    const pdf = makePdf('/OC /a BDC 1 0 0 rg 0 0 5 5 re f EMC /OC /b BDC 0 0 1 rg 9 9 5 5 re f EMC', extra, '<< /Properties << /a 10 0 R /b 11 0 R >> >>');
    const { layers } = await pdfToSVG(pdf);
    expect(layers?.map((l) => [l.name, l.hidden])).toEqual([
      ['Back', false],
      ['Guides', true],
    ]);
    expect(layers?.[0].svg).toContain('#ff0000');
    expect(layers?.[0].svg).not.toContain('#0000ff');
    expect(layers?.[1].svg).toContain('#0000ff');
  });

  it('refuses PostScript-only Illustrator files', async () => {
    await expect(pdfToSVG(enc('%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator'))).rejects.toThrow(/PDF Compatible/);
  });

  it('reads compressed streams, object streams and axial gradients', async () => {
    const deflate = async (t: string) => new Uint8Array(await new Response(new Blob([enc(t)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const content = await deflate('/Sh1 sh');
    // The page and the shading live in a compressed object stream, as in newer Illustrator files.
    const objs = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Shading << /Sh1 6 0 R >> >> >> ' + '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 200 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>';
    const second = objs.indexOf('<< /ShadingType');
    const headTxt = `3 0 6 ${second} `;
    const objstm = await deflate(headTxt + objs);
    const parts: Uint8Array[] = [
      enc('%PDF-1.5\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n'),
      enc(`4 0 obj << /Length ${content.length} /Filter /FlateDecode >>\nstream\n`),
      content,
      enc('\nendstream\nendobj\n'),
      enc(`5 0 obj << /Type /ObjStm /N 2 /First ${headTxt.length} /Length ${objstm.length} /Filter /FlateDecode >>\nstream\n`),
      objstm,
      enc('\nendstream\nendobj\n%%EOF'),
    ];
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      all.set(p, o);
      o += p.length;
    }
    const { svg, notes } = await pdfToSVG(all);
    expect(notes).toEqual([]);
    expect(svg).toContain('<linearGradient');
    expect(svg).toContain('stop-color="#ff0000"');
    expect(svg).toContain('stop-color="#0000ff"');
  });
});
