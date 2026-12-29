from datetime import datetime
import unittest

from app.blueprints.helpdesk import expected_technical_password


class HelpdeskTechnicalPasswordTest(unittest.TestCase):
	def test_formula_dd_plus_mm_plus_yy_times_1861(self):
		# Exemplo validado: 29/12/2026 -> (29 + 12 + 26) * 1861 = 67 * 1861 = 124687
		self.assertEqual(
			expected_technical_password(datetime(2026, 12, 29, 15, 30)),
			"124687",
		)
		# Virada de ano: 01/01/2027 -> (1 + 1 + 27) * 1861 = 29 * 1861 = 53969
		self.assertEqual(
			expected_technical_password(datetime(2027, 1, 1, 0, 5)),
			"53969",
		)


if __name__ == "__main__":
	unittest.main()
