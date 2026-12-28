import json
import unittest
from unittest.mock import patch
from uuid import uuid4
import bridge


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.management = uuid4().hex
        self.key = uuid4().hex
        self.row = ("https://provider.example", {"site_name":"Example", "site_type":"new-api",
                    "account_info":{"id":12,"access_token":self.management}}, {}, "test")

    def test_scope(self):
        settings = {"channels":{"active":{"enabled":True},"off":{"enabled":False},"old":{"enabled":True}},"archived":["old"]}
        accounts = {k:{**self.row[1],"site_url":self.row[0]} for k in settings["channels"]}
        self.assertEqual(len(bridge.active_accounts(settings, {"imported":accounts,"local":uuid4().hex})),1)

    def test_end_to_end(self):
        calls=[]
        def request(url,headers,body=None,**kw):
            calls.append(url)
            if url.startswith(bridge.SOURCE):
                self.assertNotIn(self.management,json.dumps(body))
                self.assertEqual(body["channels"][0]["keys"],["sk-"+self.key])
                return {"results":[{"position":0,"status":"ok","added":1,"duplicates":0,"total":1}]}
            self.assertEqual(headers["Authorization"],"Bearer "+self.management)
            if "/key" in url:
                self.assertEqual(body,{})
                return {"data":{"key":self.key}}
            return {"data":{"items":[{"id":1,"key":"***"},{"id":2,"key":self.key},{"id":3,"key":self.management}]}}
        with patch.object(bridge,"request",request), patch.object(bridge,"read_accounts",return_value=[self.row]), patch.object(bridge,"destination",return_value={}):
            preview = bridge.transfer()
            self.assertEqual(len(calls),2)
            self.assertEqual(preview["readable"],1)
            self.assertEqual(preview["skipped"],1)
            result=bridge.dispatch({"method":"tools/call","params":{"name":"import_modelport_keys","arguments":{"commit":True}}})
            self.assertEqual(json.loads(result["content"][0]["text"])["added"],1)
            self.assertNotIn(self.key,json.dumps(result))
            self.assertNotIn(self.management,json.dumps(result))
            self.assertEqual(calls[-1],bridge.SOURCE+"/import-keys")

    def test_reject_arbitrary_sources_and_secrets(self):
        with patch.object(bridge,"transfer") as transfer:
            for args in [{"commit":"yes"},{"url":"https://other.test"},{"hosts":[]},{"apiKey":self.key}]:
                result=bridge.dispatch({"method":"tools/call","params":{"name":"import_modelport_keys","arguments":args}})
                self.assertTrue(result["isError"])
            transfer.assert_not_called()


if __name__ == "__main__":
    unittest.main()
