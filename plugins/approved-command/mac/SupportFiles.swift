import Darwin
import Foundation

let supportFolderName = "NOTREcode approved command"
let maxMachinesFileBytes = 262_144
let maxKeyBlobBytes = 16_384

func defaultSupportDirectory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent(supportFolderName, isDirectory: true)
}

private func checkExistingDirectory(_ directory: URL) -> Result<Void, Refusal> {
    var info = stat()
    if lstat(directory.path, &info) != 0 {
        let code = errno
        if code == ENOENT {
            return .failure(Refusal(message: "The folder \(directory.path) does not exist. Nothing was signed. Next step: run 'approve-command create-key' and 'approve-command add-machine' first."))
        }
        return .failure(Refusal(message: "Could not inspect \(directory.path): \(String(cString: strerror(code))). Nothing was signed."))
    }
    guard (info.st_mode & S_IFMT) == S_IFDIR else {
        return .failure(Refusal(message: "\(directory.path) is not a folder. Nothing was signed. Next step: inspect it by hand."))
    }
    guard info.st_uid == getuid() else {
        return .failure(Refusal(message: "\(directory.path) belongs to another user. Nothing was signed. Next step: inspect it by hand."))
    }
    guard (info.st_mode & 0o077) == 0 else {
        return .failure(Refusal(message: "\(directory.path) is accessible by group or others. Nothing was signed. Next step: run 'chmod 700 \(directory.path)'."))
    }
    guard (info.st_mode & 0o700) == 0o700 else {
        return .failure(Refusal(message: "\(directory.path) is not readable, writable and searchable by you. Nothing was signed. Next step: run 'chmod 700 \(directory.path)'."))
    }
    return .success(())
}

func validateExistingDirectory(_ directory: URL) -> Result<Void, Refusal> {
    checkExistingDirectory(directory)
}

func ensureSupportDirectory(_ directory: URL) -> Result<Void, Refusal> {
    let parent = directory.deletingLastPathComponent()
    var parentInfo = stat()
    if lstat(parent.path, &parentInfo) != 0 {
        if errno != ENOENT {
            return .failure(Refusal(message: "Could not inspect \(parent.path): \(String(cString: strerror(errno))). Nothing was changed."))
        }
        do {
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch {
            return .failure(Refusal(message: "Could not create \(parent.path): \(error.localizedDescription). Nothing was changed."))
        }
    }
    var info = stat()
    if lstat(directory.path, &info) == 0 {
        return checkExistingDirectory(directory)
    }
    if errno != ENOENT {
        return .failure(Refusal(message: "Could not inspect \(directory.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    if mkdir(directory.path, 0o700) != 0 {
        let code = errno
        if code == EEXIST {
            return checkExistingDirectory(directory)
        }
        return .failure(Refusal(message: "Could not create \(directory.path): \(String(cString: strerror(code))). Nothing was changed."))
    }
    if chmod(directory.path, 0o700) != 0 {
        let code = errno
        return .failure(Refusal(message: "Could not set permissions on \(directory.path): \(String(cString: strerror(code))). Nothing was changed."))
    }
    return .success(())
}

func secureFileExists(_ url: URL) -> Result<Bool, Refusal> {
    var info = stat()
    if lstat(url.path, &info) == 0 {
        return .success(true)
    }
    if errno == ENOENT {
        return .success(false)
    }
    return .failure(Refusal(message: "Could not inspect \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
}

func readSecureFile(_ url: URL, maxBytes: Int) -> Result<Data, Refusal> {
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    if fd < 0 {
        let code = errno
        if code == ENOENT {
            return .failure(Refusal(message: "Missing file \(url.path). Nothing was signed. Next step: run 'approve-command create-key' and 'approve-command add-machine' as needed."))
        }
        if code == ELOOP {
            return .failure(Refusal(message: "\(url.path) is a symbolic link; refusing to read it. Nothing was signed. Next step: inspect it by hand."))
        }
        return .failure(Refusal(message: "Could not open \(url.path): \(String(cString: strerror(code))). Nothing was signed."))
    }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0 else {
        return .failure(Refusal(message: "Could not inspect \(url.path): \(String(cString: strerror(errno))). Nothing was signed."))
    }
    guard (info.st_mode & S_IFMT) == S_IFREG else {
        return .failure(Refusal(message: "\(url.path) is not a regular file. Nothing was signed. Next step: inspect it by hand."))
    }
    guard info.st_uid == getuid() else {
        return .failure(Refusal(message: "\(url.path) belongs to another user. Nothing was signed. Next step: inspect it by hand."))
    }
    guard (info.st_mode & 0o077) == 0 else {
        return .failure(Refusal(message: "\(url.path) is accessible by group or others. Nothing was signed. Next step: run 'chmod 600 \(url.path)'."))
    }
    guard info.st_size >= 0, info.st_size <= off_t(maxBytes) else {
        return .failure(Refusal(message: "\(url.path) is too large. Nothing was signed. Next step: inspect it by hand."))
    }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while true {
        let count = read(fd, &buffer, buffer.count)
        if count < 0 {
            if errno == EINTR {
                continue
            }
            return .failure(Refusal(message: "Could not read \(url.path): \(String(cString: strerror(errno))). Nothing was signed."))
        }
        if count == 0 {
            break
        }
        data.append(contentsOf: buffer[0..<count])
        if data.count > maxBytes {
            return .failure(Refusal(message: "\(url.path) is too large. Nothing was signed. Next step: inspect it by hand."))
        }
    }
    return .success(data)
}

func writeSecureFile(_ url: URL, data: Data, exclusive: Bool) -> Result<Void, Refusal> {
    if exclusive {
        return writeNewSecureFile(url, data: data)
    }
    return replaceSecureFile(url, data: data)
}

func writeNewSecureFile(_ url: URL, data: Data) -> Result<Void, Refusal> {
    let flags = O_WRONLY | O_CLOEXEC | O_NOFOLLOW | O_CREAT | O_EXCL
    let fd = open(url.path, flags, mode_t(0o600))
    if fd < 0 {
        let code = errno
        if code == EEXIST {
            return .failure(Refusal(message: "\(url.path) already exists. Nothing was changed."))
        }
        if code == ELOOP {
            return .failure(Refusal(message: "\(url.path) is a symbolic link; refusing to write it. Nothing was changed."))
        }
        return .failure(Refusal(message: "Could not open \(url.path): \(String(cString: strerror(code))). Nothing was changed."))
    }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0 else {
        return .failure(Refusal(message: "Could not inspect \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    guard (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid() else {
        return .failure(Refusal(message: "\(url.path) is not a regular file owned by you. Nothing was changed."))
    }
    if fchmod(fd, 0o600) != 0 {
        return .failure(Refusal(message: "Could not set permissions on \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    var offset = 0
    let bytes = [UInt8](data)
    while offset < bytes.count {
        let count = bytes[offset...].withUnsafeBytes { raw in
            write(fd, raw.baseAddress, raw.count)
        }
        if count < 0 {
            if errno == EINTR {
                continue
            }
            return .failure(Refusal(message: "Could not write \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
        }
        offset += count
    }
    if fsync(fd) != 0 {
        return .failure(Refusal(message: "Could not flush \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    return .success(())
}

// replaceSecureFile writes a new file beside the old one, flushes it, and only then renames it over the old one, so a
// write that cannot finish leaves the old file exactly as it was.
func replaceSecureFile(_ url: URL, data: Data) -> Result<Void, Refusal> {
    var current = stat()
    if lstat(url.path, &current) == 0 {
        if (current.st_mode & S_IFMT) == S_IFLNK {
            return .failure(Refusal(message: "\(url.path) is a symbolic link; refusing to write it. Nothing was changed."))
        }
        guard (current.st_mode & S_IFMT) == S_IFREG, current.st_uid == getuid() else {
            return .failure(Refusal(message: "\(url.path) is not a regular file owned by you. Nothing was changed."))
        }
    } else if errno != ENOENT {
        return .failure(Refusal(message: "Could not inspect \(url.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    let temporary = url.deletingLastPathComponent()
        .appendingPathComponent(".\(url.lastPathComponent).\(getpid()).\(DispatchTime.now().uptimeNanoseconds).new")
    let fd = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, mode_t(0o600))
    if fd < 0 {
        return .failure(Refusal(message: "Could not create \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    func stop(_ message: String) -> Result<Void, Refusal> {
        close(fd)
        unlink(temporary.path)
        return .failure(Refusal(message: message))
    }
    var created = stat()
    guard fstat(fd, &created) == 0 else {
        return stop("Could not inspect \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed.")
    }
    guard (created.st_mode & S_IFMT) == S_IFREG, created.st_uid == getuid() else {
        return stop("\(temporary.path) is not a regular file owned by you. Nothing was changed.")
    }
    guard fchmod(fd, 0o600) == 0 else {
        return stop("Could not set permissions on \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed.")
    }
    var offset = 0
    let bytes = [UInt8](data)
    while offset < bytes.count {
        let count = bytes[offset...].withUnsafeBytes { raw in
            write(fd, raw.baseAddress, raw.count)
        }
        if count < 0 {
            if errno == EINTR {
                continue
            }
            return stop("Could not write \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed.")
        }
        offset += count
    }
    guard fsync(fd) == 0 else {
        return stop("Could not flush \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed.")
    }
    guard close(fd) == 0 else {
        unlink(temporary.path)
        return .failure(Refusal(message: "Could not close \(temporary.path): \(String(cString: strerror(errno))). Nothing was changed."))
    }
    guard rename(temporary.path, url.path) == 0 else {
        unlink(temporary.path)
        return .failure(Refusal(message: "Could not put the new \(url.path) in place: \(String(cString: strerror(errno))). Nothing was changed."))
    }
    return .success(())
}

final class LockFile {
    private var fd: Int32

    private init(fd: Int32) {
        self.fd = fd
    }

    deinit {
        close(fd)
    }

    func release() {
        if fd >= 0 {
            close(fd)
            fd = -1
        }
    }

    static func acquire(directory: URL) -> Result<LockFile, Refusal> {
        let url = directory.appendingPathComponent("lock")
        let fd = open(url.path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, mode_t(0o600))
        if fd < 0 {
            let code = errno
            if code == ELOOP {
                return .failure(Refusal(message: "\(url.path) is a symbolic link; refusing to use it. Nothing was signed."))
            }
            return .failure(Refusal(message: "Could not open \(url.path): \(String(cString: strerror(code))). Nothing was signed."))
        }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid() else {
            close(fd)
            return .failure(Refusal(message: "\(url.path) is not a regular file owned by you. Nothing was signed."))
        }
        if fchmod(fd, 0o600) != 0 {
            let code = errno
            close(fd)
            return .failure(Refusal(message: "Could not set permissions on \(url.path): \(String(cString: strerror(code))). Nothing was signed."))
        }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 {
            let code = errno
            close(fd)
            if code == EWOULDBLOCK || code == EAGAIN {
                return .failure(Refusal(message: "Another approval is already open on this Mac. Nothing was signed. Next step: wait for it to finish, then ask again."))
            }
            return .failure(Refusal(message: "Could not lock \(url.path): \(String(cString: strerror(code))). Nothing was signed."))
        }
        return .success(LockFile(fd: fd))
    }
}
