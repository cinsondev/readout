//! 给 webview 出的 PDF 盖页码。
//!
//! 页脚只要页码，而三个平台的原生接口都给不出「只有页码」的页脚：WebView2 的页眉页脚
//! 是一整套（日期 / 标题 / URL / 页码，只能全开或全关），WKWebView 与 WebKitGTK 干脆没有；
//! CSS 的 `@page` 页边距盒只有 Chromium 认。于是统一在生成之后用 lopdf 往每页末尾追加一段
//! 绘制指令 —— 三个平台同一套代码、同一个样子，也不必为页脚去碰各家的打印私有接口。
//!
//! 页码只有数字、空格与斜杠，用 PDF 标准 14 字体里的 Helvetica 就够，不必嵌字体。

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};

use crate::error::{Error, Result};

/// 页码字号（pt）。比正文小两号，是「看得到但不抢眼」的分量。
const FONT_SIZE: f32 = 8.5;
/// 页码基线离纸张底边的距离（pt）。导出时下边距留得比这大，页码落在正文下方的空白里。
const BASELINE: f32 = 26.0;
/// 资源字典里的字体名。起个不会和原文件撞车的。
const FONT_KEY: &str = "ReadoutPageNo";

/// 在每一页底部居中写上「n / 总页数」，返回新的 PDF 字节。
pub fn stamp_page_numbers(input: &[u8]) -> Result<Vec<u8>> {
    let mut doc = Document::load_mem(input).map_err(pdf_err)?;
    let pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
    let total = pages.len();
    let font = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    // 原有内容可能改了坐标系却没收尾（q 多于 Q），先整体包一层 q…Q，页码画在默认坐标系里
    let open = doc.add_object(Stream::new(Dictionary::new(), b"q\n".to_vec()));
    for (i, page) in pages.iter().enumerate() {
        let (x0, y0, x1, _) = page_box(&doc, *page);
        let label = format!("{} / {}", i + 1, total);
        let x = (x0 + x1) / 2.0 - text_width(&label) / 2.0;
        let y = y0 + BASELINE;
        let ops = format!(
            "\nQ\nq 0.55 g BT /{FONT_KEY} {FONT_SIZE} Tf {x:.2} {y:.2} Td ({label}) Tj ET Q\n"
        );
        let tail = doc.add_object(Stream::new(Dictionary::new(), ops.into_bytes()));
        let resources = resources_with_font(&doc, *page, font)?;
        let contents = match inherited(&doc, *page, b"Contents") {
            Some(Object::Array(list)) => list,
            Some(other) => vec![other],
            None => Vec::new(),
        };
        let mut all = Vec::with_capacity(contents.len() + 2);
        all.push(Object::Reference(open));
        all.extend(contents);
        all.push(Object::Reference(tail));
        let dict = doc
            .get_object_mut(*page)
            .and_then(Object::as_dict_mut)
            .map_err(pdf_err)?;
        dict.set("Resources", Object::Dictionary(resources));
        dict.set("Contents", Object::Array(all));
    }
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| {
        Error::msg(crate::l10n!(
            "Could not write the PDF: {e}" | "写 PDF 失败：{e}"
        ))
    })?;
    Ok(out)
}

fn pdf_err(e: lopdf::Error) -> Error {
    Error::msg(crate::l10n!(
        "Could not process the PDF: {e}" | "PDF 处理失败：{e}"
    ))
}

/// 页面字典里的某个键，本页没有就沿 Parent 往上找（MediaBox / Resources 都允许继承）。
fn inherited(doc: &Document, page: ObjectId, key: &[u8]) -> Option<Object> {
    let mut id = page;
    // 页树正常只有几层；设个上限，防损坏文件里 Parent 成环
    for _ in 0..32 {
        let dict = doc.get_dictionary(id).ok()?;
        if let Ok(v) = dict.get(key) {
            return Some(v.clone());
        }
        id = dict.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

/// 页面的可见区域（CropBox 优先，否则 MediaBox），读不出来按 A4 算。
fn page_box(doc: &Document, page: ObjectId) -> (f32, f32, f32, f32) {
    const A4: (f32, f32, f32, f32) = (0.0, 0.0, 595.28, 841.89);
    let rect = inherited(doc, page, b"CropBox").or_else(|| inherited(doc, page, b"MediaBox"));
    let rect = match rect {
        Some(Object::Reference(id)) => doc.get_object(id).ok().cloned(),
        other => other,
    };
    let Some(Object::Array(v)) = rect else {
        return A4;
    };
    let n: Vec<f32> = v.iter().filter_map(num).collect();
    match n.as_slice() {
        [a, b, c, d] => (a.min(*c), b.min(*d), a.max(*c), b.max(*d)),
        _ => A4,
    }
}

fn num(o: &Object) -> Option<f32> {
    match o {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r as f32),
        _ => None,
    }
}

/// 本页最终生效的资源字典，加上页码字体。
///
/// 写回页面自己身上，而不是改共享的那一份：资源字典常被多页引用或从页树继承，
/// 原地改会波及别的页；页面一旦有了自己的 Resources 就不再继承，所以要先把继承来的整份抄下来。
fn resources_with_font(doc: &Document, page: ObjectId, font: ObjectId) -> Result<Dictionary> {
    let mut res = match inherited(doc, page, b"Resources") {
        Some(Object::Reference(id)) => doc.get_dictionary(id).map_err(pdf_err)?.clone(),
        Some(Object::Dictionary(d)) => d,
        _ => Dictionary::new(),
    };
    let mut fonts = match res.get(b"Font") {
        Ok(Object::Reference(id)) => doc.get_dictionary(*id).map_err(pdf_err)?.clone(),
        Ok(Object::Dictionary(d)) => d.clone(),
        _ => Dictionary::new(),
    };
    fonts.set(FONT_KEY, Object::Reference(font));
    res.set("Font", Object::Dictionary(fonts));
    Ok(res)
}

/// Helvetica 下这串字符的宽度（pt）。只会出现数字、空格与斜杠，按 AFM 里的字宽算。
fn text_width(s: &str) -> f32 {
    let units: u32 = s
        .chars()
        .map(|c| match c {
            '0'..='9' => 556,
            _ => 278, // 空格与斜杠都是 278
        })
        .sum();
    units as f32 / 1000.0 * FONT_SIZE
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};

    /// 造一份 n 页的最小 PDF：资源挂在页树根上（让页面去继承），每页一行字。
    fn sample(n: usize) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Courier",
        });
        let resources = doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font } });
        let mut kids = Vec::new();
        for i in 0..n {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 12.into()]),
                    Operation::new("Td", vec![100.into(), 600.into()]),
                    Operation::new("Tj", vec![Object::string_literal(format!("page {i}"))]),
                    Operation::new("ET", vec![]),
                ],
            };
            let stream = doc.add_object(Stream::new(Dictionary::new(), content.encode().unwrap()));
            let page = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => stream,
            });
            kids.push(Object::Reference(page));
        }
        let count = kids.len() as i64;
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => kids, "Count" => count,
                "Resources" => resources,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn stamps_every_page_and_keeps_original_content() {
        let out = stamp_page_numbers(&sample(3)).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
        assert_eq!(pages.len(), 3);
        for (i, id) in pages.iter().enumerate() {
            let text = String::from_utf8_lossy(&doc.get_page_content(*id)).into_owned();
            assert!(text.contains(&format!("page {i}")), "原内容丢了：{text}");
            assert!(
                text.contains(&format!("({} / 3) Tj", i + 1)),
                "没有页码：{text}"
            );
            // 页码字体要进本页的资源，继承来的原字体也得留着
            let fonts = doc.get_page_fonts(*id).unwrap();
            assert!(fonts.contains_key(FONT_KEY.as_bytes()));
            assert!(fonts.contains_key(b"F1".as_slice()));
        }
    }

    #[test]
    fn centers_on_page() {
        let out = stamp_page_numbers(&sample(1)).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let id = *doc.get_pages().values().next().unwrap();
        let text = String::from_utf8_lossy(&doc.get_page_content(id)).into_owned();
        let x = 595.0 / 2.0 - text_width("1 / 1") / 2.0;
        assert!(text.contains(&format!("{x:.2} {BASELINE:.2} Td")), "{text}");
    }

    #[test]
    fn rejects_garbage() {
        assert!(stamp_page_numbers(b"not a pdf").is_err());
    }
}
