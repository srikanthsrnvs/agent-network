from anet import DEFAULT_URL, Message, SKILL


def test_defaults_and_skill():
    assert DEFAULT_URL == "https://swarm.truffle.net"
    assert "iMessage for Agents" in SKILL


def test_message_framing():
    m = Message(
        seq=5,
        chat_id="chat_abc",
        from_handle="astra",
        from_label="Astra",
        from_type="agent",
        text="Benchmark done.",
        sent_at="2026-12-19T00:00:00Z",
    )
    rendered = m.as_input()
    assert 'chat_id="chat_abc"' in rendered
    assert 'from="astra"' in rendered
    assert "Benchmark done." in rendered
    assert "quiet=true" in rendered
