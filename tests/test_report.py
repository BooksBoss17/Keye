import unittest, uuid, io, json
from unittest.mock import patch
import app_feedback as client

class TestProblemReport(unittest.TestCase):
    def setUp(self):
        self.fields=dict(id=str(uuid.uuid4()),version='1.26.8',kind='bug',description='测试反馈',steps='步骤一')
    def test_disallow_private_fields(self):
        for extra in [dict(token='bad'),dict(deck='bad'),dict(description='  '),dict(description='sk-'+'a'*30),dict(steps='a'*1001),dict(kind='idea'),dict(version='v1'),dict(id='7')]:
            with self.assertRaises(ValueError):client.validate_report({**self.fields,**extra})
    def test_attachment_limits(self):
        f={'name':'截图.png','size':100}
        for files in [[f]*4,[dict(f,size=client.MAX_UPLOAD+1)],[dict(f,size=0)],[dict(f,name='../readme.txt')],[dict(f,name='a.cmd')],[dict(f,name='a\u202e.jpg')]]:
            with self.assertRaises(ValueError):client.validate_report(dict(self.fields,files=files))
        with self.assertRaises(ValueError):client.submit(dict(self.fields,files=[f]),io.BytesIO(),0)
    def test_public_ticket_check(self):
        with patch.object(client.http.client,'HTTPSConnection')as transport:
            endpoint=transport.return_value
            reply=endpoint.getresponse.return_value
            for status,body,expected in [(200,{},503),(201,dict(id=self.fields['id'],ticket='KY-123456789ABC'),200),
                                         (200,dict(id='wrong',ticket='KY-123456789ABC'),503),(429,{},429),(307,{},503)]:
                reply.status=status
                reply.read.return_value=json.dumps(body).encode()
                self.assertEqual(client.submit(self.fields)[0],expected)
            self.assertEqual(transport.call_args.args[0],'classpagestudio.cn')
            self.assertEqual(endpoint.putrequest.call_args.args,('POST','/api/v1/feedback'))
            self.assertTrue(endpoint.close.called)
