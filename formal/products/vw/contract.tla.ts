export let pending = false;
export let age = 0;
export let mails = 0;
export let failedMails = 0;
export let logins = 0;
export let mailOn = true;
export let postponed = false;
export let falseAlarm = false;
let unanswered = 0;

function forget(): void {
	pending = false;
	age = 0;
	unanswered = 0;
}

export function passwordAccepted(): void {
	if (logins === 4) return;
	logins = logins + 1;
	if (!mailOn && age === 3) forget();
	pending = true;
	if (age < unanswered) postponed = true;
}

export function secondFactorPasses(): void {
	forget();
}

export function fourMinutesPass(): void {
	if (!pending || age === 3) return;
	age = age + 1;
	unanswered = unanswered + 1;
}

export function noticeJobRuns(): void {
	if (mailOn && age > 0) {
		mails = mails + 1;
		if (unanswered === 0) falseAlarm = true;
		forget();
	} else if (!mailOn && age === 3) {
		forget();
	}
}

export function noticeJobCannotMail(): void {
	if (!mailOn || failedMails === 2) return;
	if (age > 0) failedMails = failedMails + 1;
}

export function mailIsTurnedOff(): void {
	mailOn = false;
}

export function repeatedLoginsNeverPostponeTheNotice(): boolean {
	return !postponed;
}

export function onlyOverdueLoginsAreReported(): boolean {
	return !falseAlarm;
}

export function eachLoginIsReportedAtMostOnce(): boolean {
	return mails <= logins;
}
