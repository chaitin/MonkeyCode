// Coordinates permission completion and scene activation on the main thread.
// Granting permission does not mean the permission alert has finished dismissing.
final class QrAuthorizationFlow {
  enum Permission { case notDetermined, authorized, denied }

  private let permission: () -> Permission
  private let request: (@escaping (Bool) -> Void) -> Void
  private let canPresent: () -> Bool
  private let present: () -> Void
  private let deny: () -> Void
  private var started = false
  private var pending = true
  private var authorized = false

  init(permission: @escaping () -> Permission,
       request: @escaping (@escaping (Bool) -> Void) -> Void,
       canPresent: @escaping () -> Bool,
       present: @escaping () -> Void,
       deny: @escaping () -> Void) {
    self.permission = permission
    self.request = request
    self.canPresent = canPresent
    self.present = present
    self.deny = deny
  }

  func start() {
    guard pending, !started else { return }
    started = true
    switch permission() {
    case .authorized:
      permissionResolved(true)
    case .notDetermined:
      request { [weak self] granted in self?.permissionResolved(granted) }
    case .denied:
      permissionResolved(false)
    }
  }

  /// Called by app/scene activation; repeated notifications cannot open two scanners.
  func resume() {
    guard pending, authorized, canPresent() else { return }
    pending = false
    present()
  }

  func cancel() { pending = false }

  private func permissionResolved(_ granted: Bool) {
    guard pending else { return }
    guard granted else {
      pending = false
      deny()
      return
    }
    authorized = true
    resume()
  }
}
