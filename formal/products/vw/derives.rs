use proc_macro::{Delimiter, TokenStream, TokenTree};

#[proc_macro_derive(Identifiable, attributes(diesel))]
pub fn identifiable(_: TokenStream) -> TokenStream {
    TokenStream::new()
}

#[proc_macro_derive(Insertable, attributes(diesel))]
pub fn insertable(_: TokenStream) -> TokenStream {
    TokenStream::new()
}

#[proc_macro_derive(AsChangeset, attributes(diesel))]
pub fn as_changeset(_: TokenStream) -> TokenStream {
    TokenStream::new()
}

#[proc_macro_derive(Queryable, attributes(diesel))]
pub fn queryable(input: TokenStream) -> TokenStream {
    let tokens: Vec<TokenTree> = input.into_iter().collect();
    let name = tokens
        .windows(2)
        .find_map(|pair| (pair[0].to_string() == "struct").then(|| pair[1].to_string()))
        .expect("a struct");
    let body = tokens
        .iter()
        .rev()
        .find_map(|token| match token {
            TokenTree::Group(group) if group.delimiter() == Delimiter::Brace => Some(group.stream()),
            _ => None,
        })
        .expect("named fields");
    let body: Vec<String> = body.into_iter().map(|token| token.to_string()).collect();
    let fields: String = body
        .windows(3)
        .filter(|part| part[0] == "pub" && part[2] == ":")
        .map(|part| format!("{0}: ::diesel::FromValue::from_value(row.get(\"{0}\")),", part[1]))
        .collect();
    format!("impl ::diesel::FromRow for {name} {{ fn from_row(row: &::diesel::Row) -> Self {{ Self {{ {fields} }} }} }}")
        .parse()
        .expect("valid Rust")
}
