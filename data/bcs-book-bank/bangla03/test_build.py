"""Safety checks for the incomplete, unreviewed batch 03 transcript."""
import unittest

import build


class DraftBatchTests(unittest.TestCase):
    def test_rows_remain_unverified_and_explanations_are_withheld(self):
        rows, _ = build.build()
        self.assertTrue(rows)
        self.assertTrue(all(not row["book_options"] for row in rows))
        self.assertTrue(all(not row["explanation"] for row in rows))
        sql = build.render_sql(rows)
        self.assertIn("'pending_review',", sql)
        self.assertNotIn("then 'approved'", sql)

    def test_page_841_corrections(self):
        rows, _ = build.build()
        by_locator = {row["source_locator"]: row for row in rows}
        q37 = by_locator["বই পৃ. 841 · প্রশ্ন 37"]
        self.assertIn("কল্লোল", q37["statement"])
        self.assertEqual((q37["option_a"], q37["correct"]), ("ঢেউ", "A"))
        q38 = by_locator["বই পৃ. 841 · প্রশ্ন 38"]
        self.assertEqual((q38["option_a"], q38["correct"]), ("হাসি-খুশি", "A"))


if __name__ == "__main__":
    unittest.main()
