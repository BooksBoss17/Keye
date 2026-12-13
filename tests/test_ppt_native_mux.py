"""Synthetic ISO BMFF samples. No Windows codecs or user media needed."""
import hashlib
import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ppt_native_mux as mux


def u32(*values):
    return struct.pack(">" + "I" * len(values), *values)


def box(kind, data):
    return u32(8+len(data))+kind+data


def fixture(order):
    # A variable number of complete samples per chunk and two possible
    # physical interleavings of the same independent, fake sample streams.
    tracks = [[], []]
    next_sample = [0, 0]
    head = box(b"ftyp", b"mp42")
    body = bytearray()
    for index, n in order:
        tracks[index].append((n, len(head)+8+len(body)))
        for _ in range(n):
            body.extend(bytes([index+1, next_sample[index]]))
            next_sample[index] += 1

    moov = b""
    for index, chunks in enumerate(tracks):
        count = next_sample[index]
        kind = [b"avc1", b"mp4a"][index]
        descriptions = box(b"stsd", u32(0, 1) + box(kind, b""))
        timing = box(b"stts", u32(0, 1, count, 120))
        chunk_map = box(b"stsc", u32(0,len(chunks))+b"".join(u32(i,n,1)for i,(n,_)in enumerate(chunks,1)))
        sizes = box(b"stsz", u32(0, 2, count) if index==1 else u32(0,0,count,*([2]*count)))
        offsets = box(b"stco",u32(0,len(chunks),*[pos for _,pos in chunks]))
        sample = box(b"stbl",descriptions+timing+chunk_map+sizes+offsets)
        header = box(b"mdhd", u32(0, 0, 0, 1000, count*120, 0))
        moov += box(b"trak",box(b"mdia",header+box(b"minf",sample)))
    return head + box(b"mdat",body) + box(b"moov",moov)


class StableWindowsPlaybacks(unittest.TestCase):
    def test_interleavings_have_identical_tracks_and_times(self):
        a=fixture([(0,3),(1,2),(0,7),(1,8)])
        b=fixture([(1,2),(0,6),(1,8),(0,4)])
        self.assertNotEqual(a,b)
        first=mux.stable_playback_copy(a,lambda:None)
        second=mux.stable_playback_copy(b,lambda:None)
        self.assertEqual(first,second)
        self.assertNotEqual(first,a)
        self.assertEqual(first,mux.stable_playback_copy(first,lambda:None))
        rows=mux._description(first,lambda:None)[2]
        for i,track in enumerate(rows):
            self.assertEqual(track.digest,hashlib.sha256(b"".join(bytes([i+1,j])for j in range(10))).digest())
            self.assertEqual([r[1]for r in track.blocks],[5,4,1])
        self.assertEqual(first.count(box(b"stts",u32(0,1,10,120))),2)

    def test_unsupported_or_malformed_output_is_not_rewritten(self):
        a=fixture([(0,3),(1,2),(0,7),(1,8)])
        for val in (b"",a[:-1],a.replace(b"stco",b"co64",1),a.replace(b"mp4a",b"AAAA",1),
                    a.replace(b"stsc",b"stss",1),a.replace(b"stsz",b"stz2",1),
                    a.replace(u32(0,1,10,120),u32(0,1,9,120),1)):
            self.assertIs(val,mux.stable_playback_copy(val,lambda:None))
        pos=a.index(b"stco")+12
        damaged=a[:pos]+u32(0xffffffff)+a[pos+4:]
        self.assertIs(damaged,mux.stable_playback_copy(damaged,lambda:None))

    def test_abort_while_grouping_samples(self):
        def abort():
            nonlocal calls
            calls+=1
            if calls>=2:raise InterruptedError("stop")
        calls=0
        with self.assertRaises(InterruptedError):
            mux.stable_playback_copy(fixture([(0,3),(1,2)]),abort)
