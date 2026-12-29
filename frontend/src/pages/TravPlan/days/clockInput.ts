import { readTypedClock } from "../../../components/ui/dateParts";

/** DateField retains the last valid wire time while the user is still editing the text. */
export function clocksValid(form: HTMLFormElement) {
  for (const input of form.querySelectorAll<HTMLInputElement>('input[data-field-kind="time"]')) {
    if (readTypedClock(input.value).kind === "invalid") {
      input.focus();
      return false;
    }
  }
  return true;
}
