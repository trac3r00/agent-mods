use chrono::NaiveDateTime;
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, PartialOrd)]
pub enum Value {
    Text(String),
    Number(i32),
    Time(NaiveDateTime),
}

pub trait FromValue {
    fn from_value(value: &Value) -> Self;
}
pub trait IntoValue {
    fn into_value(self) -> Value;
}
pub trait FromRow {
    fn from_row(row: &Row) -> Self;
}

impl FromValue for String {
    fn from_value(value: &Value) -> Self {
        match value {
            Value::Text(text) => text.clone(),
            other => panic!("expected text, found {other:?}"),
        }
    }
}
impl FromValue for i32 {
    fn from_value(value: &Value) -> Self {
        match value {
            Value::Number(number) => *number,
            other => panic!("expected a number, found {other:?}"),
        }
    }
}
impl FromValue for NaiveDateTime {
    fn from_value(value: &Value) -> Self {
        match value {
            Value::Time(time) => *time,
            other => panic!("expected a time, found {other:?}"),
        }
    }
}
impl IntoValue for &str {
    fn into_value(self) -> Value {
        Value::Text(self.to_owned())
    }
}
impl IntoValue for String {
    fn into_value(self) -> Value {
        Value::Text(self)
    }
}
impl IntoValue for i32 {
    fn into_value(self) -> Value {
        Value::Number(self)
    }
}
impl IntoValue for NaiveDateTime {
    fn into_value(self) -> Value {
        Value::Time(self)
    }
}
impl IntoValue for &NaiveDateTime {
    fn into_value(self) -> Value {
        Value::Time(*self)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Row(BTreeMap<&'static str, Value>);

impl Row {
    pub fn get(&self, column: &str) -> &Value {
        self.0.get(column).unwrap_or_else(|| panic!("no column {column}"))
    }
}

#[derive(Default)]
pub struct Connection {
    rows: Vec<Row>,
}

#[derive(Clone, Copy)]
pub struct Column(pub &'static str);

#[derive(Clone, Copy)]
enum Test {
    Equal,
    Before,
    AtLeast,
}

pub struct Condition {
    column: &'static str,
    test: Test,
    value: Value,
}

impl Column {
    fn test(self, test: Test, value: impl IntoValue) -> Condition {
        Condition { column: self.0, test, value: value.into_value() }
    }
    pub fn eq(self, value: impl IntoValue) -> Condition {
        self.test(Test::Equal, value)
    }
    pub fn lt(self, value: impl IntoValue) -> Condition {
        self.test(Test::Before, value)
    }
    pub fn ge(self, value: impl IntoValue) -> Condition {
        self.test(Test::AtLeast, value)
    }
}

#[derive(Clone, Copy)]
pub struct Table {
    pub primary_key: &'static [&'static str],
}

pub struct Query(Vec<Condition>);

impl Table {
    pub fn filter(self, condition: Condition) -> Query {
        Query(vec![condition])
    }
}

impl Query {
    pub fn filter(mut self, condition: Condition) -> Self {
        self.0.push(condition);
        self
    }
    fn matches(&self, row: &Row) -> bool {
        self.0.iter().all(|condition| {
            let value = row.get(condition.column);
            match condition.test {
                Test::Equal => *value == condition.value,
                Test::Before => *value < condition.value,
                Test::AtLeast => *value >= condition.value,
            }
        })
    }
    pub fn load<T: FromRow>(self, connection: &mut Connection) -> Result<Vec<T>, String> {
        Ok(connection.rows.iter().filter(|row| self.matches(row)).map(T::from_row).collect())
    }
    pub fn first<T: FromRow>(self, connection: &mut Connection) -> Result<T, String> {
        self.load(connection)?.into_iter().next().ok_or_else(|| "NotFound".to_owned())
    }
}

pub struct Delete(Query);
pub fn delete(query: Query) -> Delete {
    Delete(query)
}
impl Delete {
    pub fn execute(self, connection: &mut Connection) -> Result<usize, String> {
        let before = connection.rows.len();
        connection.rows.retain(|row| !self.0.matches(row));
        Ok(before - connection.rows.len())
    }
}

pub trait Assignments {
    fn into_row(self) -> Row;
}
impl Assignments for (Condition, Condition, Condition, Condition, Condition, Condition) {
    fn into_row(self) -> Row {
        let (a, b, c, d, e, f) = self;
        Row([a, b, c, d, e, f].into_iter().map(|cell| (cell.column, cell.value)).collect())
    }
}

pub struct Insert(Table);
pub struct InsertValues(Table, Row);
pub fn insert_into(table: Table) -> Insert {
    Insert(table)
}
impl Insert {
    pub fn values(self, values: impl Assignments) -> InsertValues {
        InsertValues(self.0, values.into_row())
    }
}
impl InsertValues {
    pub fn execute(self, connection: &mut Connection) -> Result<usize, String> {
        let Self(table, row) = self;
        let duplicate = |known: &Row| table.primary_key.iter().all(|column| known.get(column) == row.get(column));
        if connection.rows.iter().any(duplicate) {
            return Err("UniqueViolation".to_owned());
        }
        connection.rows.push(row);
        Ok(1)
    }
}

pub mod prelude {
    pub use derives::{AsChangeset, Identifiable, Insertable, Queryable};
}
