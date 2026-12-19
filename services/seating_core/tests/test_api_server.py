from seating_core.api_server import app


def test_guest_csv_upload_route_is_registered() -> None:
    assert any(route.path == "/api/guests/import-csv" for route in app.routes)
