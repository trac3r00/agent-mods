use std::future::Future;
use std::io::{BufRead, Write};
use std::pin::pin;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

macro_rules! debug {
    ($($part:tt)*) => {{ let _ = format!($($part)*); }};
}
macro_rules! info {
    ($($part:tt)*) => {{ let _ = format!($($part)*); }};
}
macro_rules! error {
    ($($part:tt)*) => {{ let _ = format!($($part)*); }};
}

#[derive(Default)]
struct World {
    mail_on: bool,
    mail_fails: bool,
    mails: u32,
    failed_mails: u32,
}
static WORLD: Mutex<World> = Mutex::new(World { mail_on: true, mail_fails: false, mails: 0, failed_mails: 0 });
fn world() -> MutexGuard<'static, World> {
    WORLD.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Config;
pub static CONFIG: Config = Config;
impl Config {
    pub fn incomplete_2fa_time_limit(&self) -> i64 {
        3
    }
    pub fn email_expiration_time(&self) -> u64 {
        600
    }
    pub fn mail_enabled(&self) -> bool {
        world().mail_on
    }
}

pub mod error {
    #[derive(Debug)]
    pub struct Error(pub String);
    pub trait MapResult<T> {
        fn map_res(self, message: &str) -> Result<T, Error>;
    }
    impl MapResult<()> for Result<usize, String> {
        fn map_res(self, message: &str) -> Result<(), Error> {
            self.map(|_| ()).map_err(|cause| Error(format!("{message}: {cause}")))
        }
    }
}

pub mod auth {
    pub struct ClientIp {
        pub ip: std::net::IpAddr,
    }
}

pub mod db {
    use std::sync::{Arc, Mutex, PoisonError};

    #[derive(Clone, Default)]
    pub struct DbPool(Arc<Mutex<diesel::Connection>>);
    pub struct DbConn(Arc<Mutex<diesel::Connection>>);

    impl DbPool {
        pub async fn get(&self) -> Result<DbConn, crate::error::Error> {
            Ok(DbConn(self.0.clone()))
        }
    }
    impl DbConn {
        pub async fn run<T>(&self, work: impl FnOnce(&mut diesel::Connection) -> T) -> T {
            work(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
        }
    }

    pub mod schema {
        pub mod twofactor_incomplete {
            use diesel::{Column, Table};
            pub const table: Table = Table { primary_key: &["user_uuid", "device_uuid"] };
            pub const user_uuid: Column = Column("user_uuid");
            pub const device_uuid: Column = Column("device_uuid");
            pub const device_name: Column = Column("device_name");
            pub const device_type: Column = Column("device_type");
            pub const login_time: Column = Column("login_time");
            pub const ip_address: Column = Column("ip_address");
        }
    }

    pub mod models {
        use diesel::{FromValue, IntoValue, Value};

        macro_rules! id {
            ($name:ident) => {
                #[derive(Clone, Debug, PartialEq, Eq)]
                pub struct $name(pub String);
                impl FromValue for $name {
                    fn from_value(value: &Value) -> Self {
                        Self(String::from_value(value))
                    }
                }
                impl IntoValue for &$name {
                    fn into_value(self) -> Value {
                        Value::Text(self.0.clone())
                    }
                }
            };
        }
        id!(UserId);
        id!(DeviceId);

        mod two_factor_incomplete {
            include!(env!("VW_INCOMPLETE"));
        }
        pub use two_factor_incomplete::TwoFactorIncomplete;

        pub struct User {
            pub email: String,
        }
        impl User {
            pub async fn find_by_uuid(_: &UserId, _: &crate::db::DbConn) -> Option<Self> {
                Some(Self { email: "synthetic".to_owned() })
            }
        }
        pub struct DeviceType;
        impl DeviceType {
            pub fn from_i32(number: i32) -> i32 {
                number
            }
        }
    }
}

mod mail {
    use chrono::NaiveDateTime;

    pub async fn send_incomplete_2fa_login(_: &str, _: &str, _: &NaiveDateTime, _: &str, _: &str) -> Result<(), crate::error::Error> {
        let mut world = crate::world();
        if world.mail_fails {
            world.failed_mails += 1;
            return Err(crate::error::Error("synthetic mail failure".to_owned()));
        }
        world.mails += 1;
        Ok(())
    }
}

pub mod api {
    pub type EmptyResult = Result<(), crate::error::Error>;

    pub mod two_factor {
        use crate::CONFIG;
        use crate::db::DbPool;
        use crate::db::models::{DeviceType, TwoFactorIncomplete, User};
        use crate::mail;
        use chrono::{TimeDelta, Utc};

        include!(env!("VW_NOTICES"));

        pub async fn run_notice_job(pool: DbPool) {
            send_incomplete_2fa_notifications(pool).await;
        }
    }
}

use db::models::{DeviceId, TwoFactorIncomplete, UserId};

fn ready<T>(future: impl Future<Output = T>) -> T {
    let mut future = pin!(future);
    match future.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(value) => value,
        Poll::Pending => panic!("the in-memory store never waits"),
    }
}

struct Session {
    pool: db::DbPool,
    first_login: Option<i64>,
    logins: u32,
    mails_before: u32,
    postponed: bool,
    false_alarm: bool,
}

impl Session {
    fn new() -> Self {
        *world() = World { mail_on: true, ..World::default() };
        Self { pool: db::DbPool::default(), first_login: None, logins: 0, mails_before: 0, postponed: false, false_alarm: false }
    }

    fn perform(&mut self, step: &str) -> Result<(), String> {
        let (user, device) = (UserId("synthetic-user".to_owned()), DeviceId("synthetic-device".to_owned()));
        let conn = ready(self.pool.get()).map_err(|error| error.0)?;
        let row = || ready(TwoFactorIncomplete::find_by_user_and_device(&user, &device, &conn));
        let now = chrono::Utc::now().naive_utc().0;
        match step {
            "passwordAccepted" => {
                if self.logins == 4 {
                    return Ok(());
                }
                self.logins += 1;
                let ip = auth::ClientIp { ip: std::net::IpAddr::from([192, 0, 2, 1]) };
                ready(TwoFactorIncomplete::mark_incomplete(&user, &device, "synthetic", 14, &ip, &conn)).map_err(|error| error.0)?;
                let expired = !world().mail_on && self.first_login.is_some_and(|first| now - first > 600);
                if self.first_login.is_none() || expired {
                    self.first_login = Some(now);
                }
            }
            "secondFactorPasses" => {
                ready(TwoFactorIncomplete::mark_complete(&user, &device, &conn)).map_err(|error| error.0)?;
                self.first_login = None;
            }
            "fourMinutesPass" => chrono::advance(240),
            "noticeJobRuns" => ready(api::two_factor::run_notice_job(self.pool.clone())),
            "noticeJobCannotMail" => {
                {
                    let world = world();
                    if !world.mail_on || world.failed_mails == 2 {
                        return Ok(());
                    }
                }
                world().mail_fails = true;
                ready(api::two_factor::run_notice_job(self.pool.clone()));
                world().mail_fails = false;
            }
            "mailIsTurnedOff" => world().mail_on = false,
            other => return Err(format!("Unknown step: {other}")),
        }
        let row = row();
        let mails = world().mails;
        self.false_alarm |= mails > self.mails_before && self.first_login.is_none_or(|first| now - first <= 180);
        self.mails_before = mails;
        self.postponed |= row.as_ref().is_some_and(|row| Some(row.login_time.0) != self.first_login);
        if row.is_none() {
            self.first_login = None;
        }
        Ok(())
    }

    fn state(&self) -> String {
        let (user, device) = (UserId("synthetic-user".to_owned()), DeviceId("synthetic-device".to_owned()));
        let conn = ready(self.pool.get()).expect("the in-memory pool");
        let row = ready(TwoFactorIncomplete::find_by_user_and_device(&user, &device, &conn));
        let now = chrono::Utc::now().naive_utc().0;
        let age = row.as_ref().map_or(0, |row| ((now - row.login_time.0) / 240).min(3));
        let world = world();
        format!(
            r#"{{"pending":{},"age":{age},"mails":{},"failedMails":{},"logins":{},"mailOn":{},"postponed":{},"falseAlarm":{}}}"#,
            row.is_some(),
            world.mails,
            world.failed_mails,
            self.logins,
            world.mail_on,
            self.postponed,
            self.false_alarm,
        )
    }
}

fn main() {
    let mut session = Session::new();
    let mut output = std::io::stdout().lock();
    for step in std::io::stdin().lock().lines() {
        let step = step.expect("a readable step");
        if step == "reset" {
            session = Session::new();
        } else if let Err(problem) = session.perform(&step) {
            eprintln!("{problem}");
            std::process::exit(3);
        }
        writeln!(output, "{}", session.state()).and_then(|()| output.flush()).expect("a writable state");
    }
}
