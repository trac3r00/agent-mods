use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Value {
    #[default]
    Null,
    Bool(bool),
    Integer(i64),
    Float(f64),
    String(String),
}

impl Value {
    pub fn as_i64(&self) -> Option<i64> {
        if let Self::Integer(number) = self { Some(*number) } else { None }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Integer(number) => Some(*number as f64),
            Self::Float(number) => Some(*number),
            Self::Null | Self::Bool(_) | Self::String(_) => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        if let Self::String(text) = self { Some(text) } else { None }
    }
}

impl From<i32> for Value {
    fn from(number: i32) -> Self { Self::Integer(number.into()) }
}

impl From<i64> for Value {
    fn from(number: i64) -> Self { Self::Integer(number) }
}

impl From<f32> for Value {
    fn from(number: f32) -> Self { Self::Float(number.into()) }
}

impl From<f64> for Value {
    fn from(number: f64) -> Self { Self::Float(number) }
}

impl From<&str> for Value {
    fn from(text: &str) -> Self { Self::String(text.to_owned()) }
}

pub struct Map;

impl Map {
    pub fn new() -> BTreeMap<String, Value> { BTreeMap::new() }
}

pub fn to_value<T>(_: T) -> Result<Value, ()> {
    panic!("the checked logic must not serialize")
}

#[macro_export]
macro_rules! json {
    ({ $($field:tt)* }) => { panic!("the checked logic must not build JSON objects") };
    ($value:expr) => { $crate::Value::from($value) };
}
