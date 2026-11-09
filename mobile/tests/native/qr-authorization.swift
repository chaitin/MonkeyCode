// Native permission sequencing regression; no UI automation or camera required.
@main
struct QrAuthorizationTests {
  final class Fixture {
    var status = QrAuthorizationFlow.Permission.notDetermined
    var active = false
    var requested = 0
    var presented = 0
    var denied = 0
    var completion: ((Bool) -> Void)?
    lazy var flow = QrAuthorizationFlow(
      permission: { self.status },
      request: { self.requested += 1; self.completion = $0 },
      canPresent: { self.active },
      present: { self.presented += 1 },
      deny: { self.denied += 1 }
    )
  }
  static func main() {
    // Grant callback first, scene active later: same tap must eventually open scanner.
    let grantBeforeActivation = Fixture()
    grantBeforeActivation.flow.start()
    grantBeforeActivation.completion?(true)
    assert(grantBeforeActivation.presented == 0 && grantBeforeActivation.denied == 0)
    grantBeforeActivation.active = true
    grantBeforeActivation.flow.resume()
    assert(grantBeforeActivation.presented == 1 && grantBeforeActivation.requested == 1)
    grantBeforeActivation.flow.resume()
    assert(grantBeforeActivation.presented == 1)

    // Activation before permission completion must not start capture without consent.
    let activationBeforeGrant = Fixture()
    activationBeforeGrant.flow.start()
    activationBeforeGrant.active = true
    activationBeforeGrant.flow.resume()
    assert(activationBeforeGrant.presented == 0)
    activationBeforeGrant.completion?(true)
    assert(activationBeforeGrant.presented == 1 && activationBeforeGrant.denied == 0)

    let rejected = Fixture()
    rejected.flow.start()
    rejected.completion?(false)
    rejected.active = true
    rejected.flow.resume()
    assert(rejected.denied == 1 && rejected.presented == 0)

    let alreadyAllowed = Fixture()
    alreadyAllowed.status = .authorized
    alreadyAllowed.active = true
    alreadyAllowed.flow.start()
    alreadyAllowed.flow.start()
    assert(alreadyAllowed.presented == 1 && alreadyAllowed.requested == 0)

    let returningFromBackground = Fixture()
    returningFromBackground.status = .authorized
    returningFromBackground.flow.start()
    assert(returningFromBackground.presented == 0 && returningFromBackground.denied == 0)
    returningFromBackground.active = true
    returningFromBackground.flow.resume()
    assert(returningFromBackground.presented == 1)

    let previouslyDenied = Fixture()
    previouslyDenied.status = .denied
    previouslyDenied.flow.start()
    previouslyDenied.flow.resume()
    assert(previouslyDenied.denied == 1 && previouslyDenied.requested == 0 && previouslyDenied.presented == 0)

    let cancelled = Fixture()
    cancelled.flow.start()
    cancelled.flow.cancel()
    cancelled.active = true
    cancelled.completion?(true)
    cancelled.flow.resume()
    assert(cancelled.presented == 0 && cancelled.denied == 0)
    print("7 native QR authorization sequencing checks passed")
  }
}
