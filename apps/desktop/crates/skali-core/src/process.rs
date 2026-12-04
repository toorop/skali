use std::ffi::OsStr;
use std::process::Command as StdCommand;
use tokio::process::Command as TokioCommand;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Creates a `std::process::Command` configured to suppress console windows on Windows.
pub fn std_command<S: AsRef<OsStr>>(program: S) -> StdCommand {
    let mut cmd = StdCommand::new(program);
    no_window_std(&mut cmd);
    cmd
}

/// Creates a `tokio::process::Command` configured to suppress console windows on Windows.
pub fn tokio_command<S: AsRef<OsStr>>(program: S) -> TokioCommand {
    let mut cmd = TokioCommand::new(program);
    no_window_tokio(&mut cmd);
    cmd
}

/// Applies `CREATE_NO_WINDOW` on Windows so child CLI tools spawned from a GUI app
/// never flash terminal windows.
pub fn no_window_std(cmd: &mut StdCommand) -> &mut StdCommand {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Applies `CREATE_NO_WINDOW` on Windows for `tokio::process::Command`.
pub fn no_window_tokio(cmd: &mut TokioCommand) -> &mut TokioCommand {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}
