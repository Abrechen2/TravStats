// Test script to see what the parser extracts from the Lufthansa email

const emailText = `
Von: Lufthansa Booking
An: max.mustermann@example.invalid
Betreff: Vielen Dank für Ihre Buchung | von München nach Luxemburg am 14 März 2025
Datum: Montag, 3. März 2025 09:12:40

Buchungscode: 4XKTB8
Buchungsbestätigung

14.03.2025 - 11:00 1 Stopps
MUC LUX
München Luxemburg

Dauer: 2h 55m
11:00 13:55

Reiseplan
14.03.2025 - 11:00
München
Munich
Terminal 2*

14.03.2025 - 12:00
Frankfurt am Main
Frankfurt
Terminal 1*
LH103 Durchgeführt von: Lufthansa
Airbus Industrie A321*
Economy Light

1 Stop in Frankfurt 1h 05m

14.03.2025 - 13:05
Frankfurt am Main
Frankfurt
Terminal 1*

14.03.2025 - 13:55
Luxemburg
Luxembourg
LH5642 Durchgeführt von: Air Dolomiti
Embraer 190*
Economy Light

16.03.2025 - 09:30
LUX MUC
Luxemburg München
Dauer: 1h 05m
09:30 10:35

16.03.2025 - 09:30
Luxemburg
Luxembourg

16.03.2025 - 10:35
München
Munich
Terminal 2*
LH2317 Durchgeführt von: Lufthansa Cityline
Canadair Regional Jet 900*
Economy Light

Endpreis EUR 489.20
Max Mustermann
Ticketnummer 2209876543210
`;

// Import the parser function
import { parseBookingEmail } from "./src/services/bookingParser.ts";

const subject = "Vielen Dank für Ihre Buchung | von München nach Luxemburg am 14 März 2025";

const result = parseBookingEmail(subject, emailText, undefined);

console.log("=== PARSER RESULT ===");
console.log(JSON.stringify(result, null, 2));
console.log("\n=== EXPECTED ===");
console.log("Flight Number: LH103 or LH5642 or LH2317");
console.log("Route: MUC → LUX (outbound) or LUX → MUC (return)");
console.log("Departure: MUC (München)");
console.log("Arrival: LUX (Luxemburg)");
console.log("Price: 489.20 EUR");
console.log("PNR: 4XKTB8");
