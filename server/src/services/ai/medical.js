/**
 * Medical questions go to a person, never to the model.
 *
 * A word list is a blunt first line that works even when the model misbehaves.
 * It errs towards handing off. The system rule below covers what it misses,
 * including other wording and languages.
 */

const ENGLISH = new RegExp(
  `\\b(${[
    "medicines?",
    "medications?",
    "medical",
    "drugs?",
    "tablets?",
    "pills?",
    "capsules?",
    "syrups?",
    "ointments?",
    "injections?",
    "insulin",
    "antibiotics?",
    "paracetamol",
    "ibuprofen",
    "dolo",
    "dos(e|es|age)",
    "overdose",
    "side[ -]?effects?",
    "prescriptions?",
    "doctor",
    "symptoms?",
    "fever",
    "cough",
    "head ?ache",
    "stomach ?ache",
    "pain(s|ful)?",
    "vomit(ing)?",
    "diarr?h(o)?ea",
    "loose motions?",
    "rash(es)?",
    "allerg(y|ic|ies)",
    "infection",
    "pregnan(t|cy)",
    "breast ?feeding",
    "diabet(es|ic)",
    "blood pressure",
    "sugar level",
    // Malayalam written in English letters.
    "marunnu",
    "gulika",
    "vedana",
    "thalavedana",
  ].join("|")})\\b`,
  "i",
);

// Malayalam script: medicine, tablet, fever, pain, cough, doctor, illness.
// Words join up in Malayalam, so these match inside longer ones, except where
// they only look alike: company (കമ്പനി), casually (ചുമ്മാ), in charge (ചുമതല).
const MALAYALAM = /മരുന്ന|ഗുളിക|(?<!കമ്)പനി|വേദന|ചുമ(?!്മ|തല)|ഡോക്ടർ|രോഗ/;

/** Also sent to the media service, which checks a caller's words with them. */
export const MEDICAL_PATTERNS = Object.freeze([ENGLISH, MALAYALAM]);

export const isMedicalQuestion = (text) => MEDICAL_PATTERNS.some((pattern) => pattern.test(text ?? ""));

export const MEDICAL_REPLY =
  "I can't answer medical questions here. I've passed your message to our team and a person will reply. If this is urgent, please contact a doctor or emergency services.";

export const MEDICAL_RULE =
  "Never give medical advice or information about medicines, symptoms, doses or treatment. For any such question, call handoff_to_human.";
